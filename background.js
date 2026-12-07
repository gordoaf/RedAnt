// RedAnt background worker. Runs one snapshot at a time:
//   Reddit thread -> full comment tree + pictures;  Reddit profile -> the user's posts and comments + pictures;
//   subreddit -> every post back to a chosen date, each with its comments + pictures;
//   PDF -> the file itself;  any other page -> main text + pictures.
// Everything lands in Downloads/RedAnt/<date>_<name>/ and the path of the main file is copied to the clipboard.
import {
  VERSION, ROOT_DIR, sleep, slug, folderStamp, utcStamp, extFromUrl, baseName, cleanUrl, fillSizeLine, fmtInt, pad,
} from './lib/util.js';
import * as R from './lib/reddit.js';
import * as P from './lib/profile.js';
import * as S from './lib/subreddit.js';
import { newPictureBook, savePictures, pictureCounts } from './lib/pictures.js';
import { renderPage } from './lib/page.js';
import { extractPage, scrapeRedditDom, readRedditFeed } from './lib/inject.js';

const LIMITS = {
  moreRequests: 150,     // extra requests per thread for comments hidden behind "load more" (each: one comment's
                         // replies, or the whole thread in another order)
  requestGapMs: 1200,    // pause between Reddit requests, to stay polite to Reddit
  // picture limits count NEW files; repeats of an already-saved picture are free
  postPictures: 40,
  commentPictures: 40,
  profilePages: 10,      // 100 items per page; Reddit stops listing at about 1,000 anyway
  profilePictures: 40,
  pagePictures: 60,
  pictureCandidates: 300, // most pictures listed per snapshot (the ones past the limit show as not saved)
  listPages: 15,          // pages of 100 per post list; Reddit stops listing at about 1,000 anyway
  feedPages: 80,          // pieces of a subreddit's own page (about 25 posts each), when the list is refused as data
  postFailures: 5,        // a subreddit run stops after this many posts in a row fail
  tabWaitMs: 10 * 60_000, // how long a subreddit run waits for its tab to come back to Reddit
};

let running = false;
let job = null;
let badgeTimer = null;
let stopRequested = false;  // the Stop button (subreddit runs)
let quietDownloads = false; // subreddit runs keep their many files out of Chrome's download list

// If the worker was stopped in the middle of a job, make sure Chrome's download bubble is back on,
// the computer is allowed to sleep again, and the popup isn't left showing a job that can't finish.
chrome.downloads.setUiOptions?.({ enabled: true })?.catch?.(() => {});
allowSleep();
chrome.storage.session.get('lastJob').then((got) => {
  const last = got?.lastJob;
  if (running || last?.status !== 'running') return;
  job = last;
  update({
    status: 'error', finishedAt: Date.now(), step: 'Interrupted',
    error: 'Chrome stopped RedAnt before it finished (the browser or the extension restarted). Files saved before that are in Downloads\\RedAnt.',
  });
}).catch(() => {});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return false;
  if (msg.type === 'start') {
    if (running) {
      sendResponse({ ok: false, error: 'busy' });
    } else {
      startJob(msg.tabId, { since: msg.since });
      sendResponse({ ok: true });
    }
  } else if (msg.type === 'stop') {
    if (running && job?.kind === 'subreddit' && !stopRequested) {
      stopRequested = true;
      update({ stopping: true });
      step('Stopping after the post being saved now…');
    }
    sendResponse({ ok: true });
  }
  return false;
});

// The shortcut can't ask how far back to go, so on a subreddit it opens the popup instead.
chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'snapshot' || !tab || tab.id == null) return;
  if (S.parseSubredditUrl(tab.url || '')) {
    Promise.resolve(chrome.action.openPopup?.()).catch(() => {
      setBadge('?', '#5f6368', 15_000);
    });
    return;
  }
  startJob(tab.id);
});

// ---------------------------------------------------------------- job state (the popup shows this)

async function update(patch) {
  job = { ...job, ...patch };
  try { await chrome.storage.session.set({ lastJob: job }); } catch { /* popup just won't update */ }
}

function step(text) {
  const line = `${new Date().toLocaleTimeString()}  ${text}`;
  return update({ step: text, log: [...(job?.log || []), line].slice(-80) });
}

function setBadge(text, color, clearAfterMs) {
  clearTimeout(badgeTimer);
  chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
  chrome.action.setBadgeText({ text }).catch(() => {});
  if (clearAfterMs) badgeTimer = setTimeout(() => chrome.action.setBadgeText({ text: '' }).catch(() => {}), clearAfterMs);
}

// While a job runs, keep the computer and its screen awake, so a long subreddit run isn't cut off
// by sleep.
function keepAwake() {
  try { chrome.power.requestKeepAwake('display'); } catch { /* not available: the job still runs */ }
}

function allowSleep() {
  try { chrome.power.releaseKeepAwake(); } catch { /* nothing to release */ }
}

async function startJob(tabId, opts = {}) {
  if (running) return;
  running = true;
  stopRequested = false;
  keepAwake();
  // Chrome stops idle workers after ~30 s; a cheap call every 20 s keeps a long thread going.
  const keepAlive = setInterval(() => { chrome.runtime.getPlatformInfo().catch(() => {}); }, 20_000);
  job = null;
  await update({ id: Date.now(), status: 'running', tabId, url: '', title: '', step: 'Starting…', log: [], startedAt: Date.now() });
  setBadge('…', '#5f6368');
  let hidDownloadBubble = false;
  try {
    const tab = await chrome.tabs.get(tabId);
    await update({ url: tab.url || '', title: tab.title || '' });
    if (!/^https?:\/\//i.test(tab.url || '')) {
      throw new Error("Chrome doesn't let extensions save this kind of page (settings pages, the Web Store, new-tab pages, local files).");
    }
    try { await chrome.downloads.setUiOptions({ enabled: false }); hidDownloadBubble = true; } catch { /* older Chrome */ }
    await ensureOffscreen();

    const rid = R.parseRedditUrl(tab.url);
    const who = rid ? null : P.parseProfileUrl(tab.url);
    const sr = rid || who ? null : S.parseSubredditUrl(tab.url);
    let out;
    if (rid) out = await snapshotReddit(tab, rid);
    else if (who) out = await snapshotProfile(tab, who);
    else if (sr) out = await snapshotSubreddit(tab, sr, opts.since);
    else if (/\.pdf$/i.test(new URL(tab.url).pathname)) out = await snapshotPdf(tab);
    else out = await snapshotPage(tab);

    const copied = await copyText(out.path);
    await update({
      status: 'done', finishedAt: Date.now(), path: out.path, downloadId: out.downloadId,
      summary: out.summary, stats: out.stats || null, copied,
      step: copied ? 'Saved. The file path is copied: paste it into your AI.' : 'Saved. (Could not copy the path by itself: use the Copy path button.)',
    });
    setBadge('✓', '#1e8e3e', 30_000);
  } catch (e) {
    await update({ status: 'error', finishedAt: Date.now(), error: String(e?.message || e), step: 'Failed' });
    setBadge('!', '#d93025', 30_000);
  } finally {
    if (hidDownloadBubble) await chrome.downloads.setUiOptions({ enabled: true }).catch(() => {});
    clearInterval(keepAlive);
    allowSleep();
    quietDownloads = false;
    stopRequested = false;
    running = false;
    chrome.offscreen.closeDocument().catch(() => {});
  }
}

function makeFolder(parts) {
  const name = [folderStamp(), ...parts.map((p) => slug(p, 50))].filter(Boolean).join('_');
  return `${ROOT_DIR}/${name}`;
}

// Fill in the size line, save snapshot.md, and build the answer startJob() reports.
async function saveSnapshot(folder, md, pictures, summary) {
  const files = pictureCounts(pictures).files;
  const { md: text, stats } = fillSizeLine(md, files ? ` · plus ${fmtInt(files)} picture file${files === 1 ? '' : 's'} in images/` : '');
  await step('Writing snapshot.md…');
  const item = await saveText(`${folder}/snapshot.md`, text, 'text/markdown');
  return { path: item.filename, downloadId: item.id, stats, summary };
}

function pictureSummary(list) {
  const c = pictureCounts(list);
  const extra = [
    c.repeats && `${c.repeats} repeat${c.repeats === 1 ? '' : 's'} skipped`,
    c.failed && `${c.failed} couldn't be saved`,
    c.skipped && `${c.skipped} over the limit`,
  ].filter(Boolean);
  return `${c.files} picture${c.files === 1 ? '' : 's'}${extra.length ? ` (${extra.join(', ')})` : ''}`;
}

// ---------------------------------------------------------------- Reddit

async function snapshotReddit(tab, rid) {
  await step('Reading the Reddit post…');
  let got;
  try {
    got = await readThread(tab.id, rid.origin, rid.postId, {
      keepRaw: true,
      onFirst: (t) => step(`Got the post and ${t.index.size} comments.`),
      onMore: (t) => step(`Loading more comments: ${t.index.size} so far (extra request ${t.requests})…`),
    });
  } catch (e) {
    await step(`Reddit's data view didn't work (${e.message}). Saving what's on screen instead.`);
    const dom = await runInTab(tab.id, scrapeRedditDom).catch(() => null);
    if (dom) return finishReddit(tab, rid, R.threadFromDom(dom), { mode: 'dom', raw: { source: cleanUrl(tab.url), read_from_screen: dom } });
    await step("Couldn't find the post on the page either. Saving it as an ordinary page.");
    return snapshotPage(tab);
  }
  const raw = { source: cleanUrl(tab.url), fetched: got.fetched };
  return finishReddit(tab, rid, got.t, { mode: 'json', raw, stopped: got.stopped, refusal: got.refusal });
}

// Read one thread: the post and its comments, then the comments hidden behind "load more" links,
// up to LIMITS.moreRequests extra requests. Hidden comments are asked for the same way as the thread
// itself (a comment's own page, or the thread in another order). Reddit's own "load more" request
// (/api/morechildren) is not used: since 2026-12 Reddit refuses it. `base` is the site part of the
// address ('' = whichever Reddit the tab is on). o.refused, shared by all threads in one run, remembers
// a refusal so a run asks no more after Reddit has said no once.
// Returns { t, fetched, stopped: false | 'cap' | 'failed' | 'refused', refusal }.
async function readThread(tabId, base, postId, o = {}) {
  const firstUrl = R.threadUrl(base, postId);
  const first = await redditJson(tabId, firstUrl);
  const t = R.newThread(first);
  const fetched = o.keepRaw ? [{ url: firstUrl, data: first }] : null;
  const say = o.say || step;
  const refused = o.refused || {};
  let failures = 0;
  let stopped = false;
  if (o.onFirst) await o.onFirst(t);
  for (;;) {
    if (!t.pending.length) break;
    if (refused.text != null) {
      stopped = 'refused';
      break;
    }
    if (t.requests >= LIMITS.moreRequests) {
      const lo = R.leftover(t);
      if (lo.ids || lo.threads) stopped = 'cap';
      break;
    }
    const req = R.takeNextRequest(t);
    if (!req) break;
    await sleep(LIMITS.requestGapMs);
    t.requests++;
    if (o.onMore) await o.onMore(t);
    const url = R.moreUrl(base, postId, req);
    try {
      const data = await redditJson(tabId, url);
      if (fetched) fetched.push({ url, data });
      R.ingestAnswer(t, req, data);
      failures = 0;
    } catch (e) {
      failures++;
      t.failed.push({ ...req, error: e.message });
      await say(`A "load more" request failed (${e.message}).`);
      // Reddit's network-security block (403 with no Reddit reason): asking again only adds refusals
      if (e.status === 403 && !e.reason) {
        refused.text = e.message;
        stopped = 'refused';
        await say("Reddit refused that request, so RedAnt won't ask for more comments again in this run. Keeping what we have.");
        break;
      }
      if (failures >= 3) {
        stopped = 'failed';
        await say('Reddit stopped answering "load more" requests. Keeping what we have.');
        break;
      }
    }
  }
  return { t, fetched, stopped, refusal: refused.text || '' };
}

async function finishReddit(tab, rid, t, opts) {
  R.numberTree(t);
  const sub = t.post.subreddit || String(t.post.subreddit_name_prefixed || '').replace(/^r\//i, '');
  const folder = makeFolder(['reddit', sub, t.post.title || tab.title]);
  const postMedia = R.collectPostMedia(t.post, LIMITS.pictureCandidates);
  const commentMedia = R.collectCommentMedia(t, LIMITS.pictureCandidates);

  if (opts.raw) {
    await step('Saving the raw data (raw.json)…');
    await saveText(`${folder}/raw.json`, JSON.stringify(opts.raw), 'application/json');
  }
  const book = newPictureBook(); // shared, so a comment re-posting the post's picture is a repeat
  await savePictureList(postMedia, folder, 'post', LIMITS.postPictures, book);
  await savePictureList(commentMedia, folder, 'comment', LIMITS.commentPictures, book);

  const md = R.renderThread(t, {
    version: VERSION, capturedAt: utcStamp(), sourceUrl: cleanUrl(tab.url), focus: rid.commentId, mode: opts.mode,
    stopped: opts.stopped, refusal: opts.refusal, maxRequests: LIMITS.moreRequests, postMedia, commentMedia,
  });
  const pics = [...postMedia, ...commentMedia];
  return saveSnapshot(folder, md, pics,
    `${fmtInt(t.index.size)} comments, ${pictureSummary(pics)}${opts.mode === 'dom' ? ', read from screen' : ''}`);
}

// ---------------------------------------------------------------- subreddit

// Every post in a subreddit back to a chosen date. First list the posts (Reddit's newest-posts list,
// plus its top-post lists if the newest list runs out before the date), then save each post with
// its comments and pictures, then write index.md, the file to hand over.
async function snapshotSubreddit(tab, sr, sinceDate) {
  const since = S.sinceFromDate(sinceDate);
  if (since == null) throw new Error('For a subreddit, click the RedAnt icon and choose how far back to go.');
  const run = S.newRun(sr, since, sinceDate);
  await update({ kind: 'subreddit', title: `r/${sr.name} back to ${sinceDate}` });
  chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
  try {
    await step(`Reading r/${sr.name}…`);
    run.newEnd = await listNewest(tab, run);
    if (run.newEnd === 'end') run.newEnd = run.listed >= 950 ? 'cap' : 'all';
    if (run.newEnd === 'cap') {
      run.topLists = S.topListsFor(run.newOldest, since, Date.now() / 1000);
      const walk = run.mode === 'page' ? walkPages : walkList;
      for (const t of run.topLists) {
        await step(`Reddit's newest-posts list ran out at ${fmtInt(run.listed)} posts. Checking its top posts of ${S.topName(t)}…`);
        if ((await walk(tab, run, { sort: 'top', t }, `top-${t}`)) === 'stopped') break;
      }
    }
    S.numberPosts(run);
    quietDownloads = true;
    const folder = makeFolder(['reddit', `r-${sr.name}`, `since-${sinceDate}`]);
    const book = newPictureBook(); // shared, so a picture posted in several threads is saved once
    const totals = { lines: 0, words: 0, chars: 0 };
    await savePosts(tab, run, folder, book, totals);

    await step('Writing index.md…');
    const pictureFiles = new Set([...book.byUrl.values()].map((r) => r.file)).size;
    const md = S.renderIndex(run, {
      version: VERSION, capturedAt: utcStamp(), sourceUrl: `https://www.reddit.com/r/${sr.name}/`, pictureFiles, totals,
    });
    const { md: text, stats } = fillSizeLine(md);
    const item = await saveText(`${folder}/index.md`, text, 'text/markdown', true);
    const saved = run.posts.filter((p) => p.result?.ok);
    const comments = saved.reduce((sum, p) => sum + p.result.comments, 0);
    const missing = run.posts.length - saved.length;
    return {
      path: item.filename, downloadId: item.id, stats,
      summary: `r/${sr.name}: ${fmtInt(saved.length)} posts, ${fmtInt(comments)} comments, ${fmtInt(pictureFiles)} pictures` +
        (missing ? `, ${fmtInt(missing)} not saved` : ''),
    };
  } finally {
    chrome.tabs.update(tab.id, { autoDiscardable: true }).catch(() => {});
  }
}

// The newest posts come from the subreddit's own pages, the way they load as you scroll. Reddit's
// network security refuses the post list as data (seen 2026-12), so that is only a backup for when
// the page can't be read.
async function listNewest(tab, run) {
  try {
    return await walkPages(tab, run, { sort: 'new' }, 'new');
  } catch (e) {
    if (!e.pageFailure) throw e;
    await step(`Couldn't read the subreddit's page (${e.message}). Asking Reddit for the post list as data instead…`);
    run.mode = 'data';
    try {
      return await walkList(tab, run, { sort: 'new' }, 'new');
    } catch (e2) {
      if (e2.reason) throw new Error(subredditRefusal(run.sr, e2));
      throw new Error(`${subredditRefusal(run.sr, e2)} Before that, its page couldn't be read either (${e.message}).`);
    }
  }
}

// Walk one of Reddit's post lists, 100 at a time. Returns 'date' (reached the chosen date),
// 'end' (the list ran out), 'stopped' (Stop button) or 'error' (Reddit stopped answering).
async function walkList(tab, run, list, via) {
  let after = null;
  for (let page = 0; page < LIMITS.listPages; page++) {
    if (stopRequested) return 'stopped';
    await sleep(LIMITS.requestGapMs);
    let data;
    try {
      data = await redditJson(tab.id, S.listPath(run.sr, list, after));
    } catch (e) {
      if (page === 0 && via === 'new') throw e;
      run.listErrors.push(`${via}: ${e.message}`);
      return 'error';
    }
    const r = S.ingestListing(run, data, via);
    if (via === 'new') {
      run.listed += r.count;
      if (r.oldest != null) run.newOldest = run.newOldest == null ? r.oldest : Math.min(run.newOldest, r.oldest);
    }
    await step(`Finding posts from ${run.sinceLabel} on: ${fmtInt(run.posts.length)} so far…`);
    if (via === 'new' && r.oldest != null && r.oldest < run.since) return 'date';
    if (!r.after || !r.count) return 'end';
    after = r.after;
  }
  return 'end';
}

// Walk the subreddit's own page: each piece holds about 25 posts and the address of the next
// piece, the way the page loads more as you scroll. If the very first piece of the newest posts
// can't be read, the error is marked pageFailure so listNewest() can try the data list instead.
async function walkPages(tab, run, list, via) {
  let url = S.feedStart(run.sr, list);
  let empty = 0;
  const first = via === 'new';
  const failed = (page, message) => {
    if (page === 0 && first) {
      const err = new Error(message);
      err.pageFailure = true;
      throw err;
    }
    run.listErrors.push(`${via}: ${message}`);
    return 'error';
  };
  for (let page = 0; page < LIMITS.feedPages; page++) {
    if (stopRequested) return 'stopped';
    await sleep(LIMITS.requestGapMs);
    let feed;
    try {
      feed = await redditFeed(tab.id, url);
    } catch (e) {
      return failed(page, e.message);
    }
    if (page === 0) {
      if (first && feed.about && !run.about) run.about = S.aboutFromPage(feed.about, run.sr.name);
      await step(`Reddit's page had ${feed.posts.length} posts and ${feed.next ? 'a' : 'no'} "load more" piece` +
        (feed.next ? '.' : ` (pieces seen: ${feed.pieces.join(' | ') || 'none'}).`));
      if (!feed.posts.length && !feed.next) return failed(page, 'it showed no posts and no "load more" piece');
    }
    const listing = S.feedToListing(feed.posts);
    if (feed.posts.length && !listing.data.children.some((c) => c.data.created_utc)) {
      return failed(page, `it had ${plural(feed.posts.length, 'post')} but RedAnt couldn't read when they were posted`);
    }
    const r = S.ingestListing(run, listing, via, { oldestIsLast: true });
    if (via === 'new') {
      run.listed += r.count;
      if (r.oldest != null) run.newOldest = run.newOldest == null ? r.oldest : Math.min(run.newOldest, r.oldest);
    }
    await step(`Finding posts from ${run.sinceLabel} on: ${fmtInt(run.posts.length)} so far…`);
    if (via === 'new' && r.oldest != null && r.oldest < run.since) return 'date';
    if (!feed.next) return 'end';
    empty = r.count ? 0 : empty + 1;
    if (empty >= 3) return 'end';
    url = feed.next;
  }
  return 'end';
}

// Only name a cause when Reddit itself gave one.
const plural = (n, word) => `${fmtInt(n)} ${word}${n === 1 ? '' : 's'}`;

function subredditRefusal(sr, e) {
  if (e.reason === 'private') return `Reddit says r/${sr.name} is private, so its posts can't be listed.`;
  if (e.reason === 'quarantined') {
    return `Reddit says r/${sr.name} is quarantined. Open it in this tab, agree to view it, then try again.`;
  }
  if (e.reason === 'banned') return `Reddit says r/${sr.name} is banned.`;
  return `Reddit refused to list r/${sr.name}'s posts (${e.message}).`;
}

async function savePosts(tab, run, folder, book, totals) {
  const n = run.posts.length;
  const started = Date.now();
  let done = 0;
  let failuresInRow = 0;
  for (const p of run.posts) {
    if (stopRequested) {
      run.stopNote = `You stopped RedAnt after ${fmtInt(done)} of ${fmtInt(n)} posts. The rest are listed below as NOT SAVED.`;
      return;
    }
    const tabState = await waitForRedditTab(tab.id);
    if (tabState !== 'ok') {
      run.stopNote = `${tabState === 'closed' ? 'The Reddit tab was closed' : 'The tab left Reddit for more than 10 minutes'} ` +
        `after ${fmtInt(done)} of ${fmtInt(n)} posts, so RedAnt stopped there. The rest are listed below as NOT SAVED.`;
      return;
    }
    const left = done ? S.fmtDuration(((Date.now() - started) / done) * (n - done) / 1000) : '';
    const label = `Post ${fmtInt(p.num)} of ${fmtInt(n)}${left ? ` (${left} left)` : ''}`;
    await step(`${label}: reading…`);
    await sleep(LIMITS.requestGapMs);
    try {
      p.result = await savePost(tab, run, p, folder, book, totals, label);
      failuresInRow = 0;
    } catch (e) {
      p.result = { ok: false, error: e.message };
      failuresInRow++;
      await step(`${label}: couldn't be saved (${e.message}).`);
      if (e.tabGone || failuresInRow >= LIMITS.postFailures) {
        run.stopNote = e.tabGone
          ? `The Reddit tab was closed after ${fmtInt(done)} of ${fmtInt(n)} posts, so RedAnt stopped there. The rest are listed below as NOT SAVED.`
          : `Reddit stopped answering (${fmtInt(failuresInRow)} posts in a row failed, the last with "${e.message}"), so RedAnt ` +
            'stopped there. The rest are listed below as NOT SAVED.';
        return;
      }
    }
    done++;
  }
}

async function savePost(tab, run, p, folder, book, totals, label) {
  const say = (text) => step(`${label}: ${text}`);
  const refused = run.moreRefused;
  const before = refused.text;
  const got = await readThread(tab.id, '', p.d.id, {
    say, refused, onMore: (t) => say(`loading more comments (${fmtInt(t.index.size)} so far)…`),
  });
  if (before == null && refused.text != null) refused.at = p.num;
  const t = got.t;
  R.numberTree(t);
  const postMedia = R.collectPostMedia(t.post, LIMITS.pictureCandidates);
  const commentMedia = R.collectCommentMedia(t, LIMITS.pictureCandidates);
  const num = pad(p.num, run.width);
  await savePictureList(postMedia, folder, `${num}_post`, LIMITS.postPictures, book, { link: '../', label: `${label}: ` });
  await savePictureList(commentMedia, folder, `${num}_comment`, LIMITS.commentPictures, book, { link: '../', label: `${label}: ` });
  const md = R.renderThread(t, {
    version: VERSION, capturedAt: utcStamp(), mode: 'json', stopped: got.stopped, refusal: got.refusal, maxRequests: LIMITS.moreRequests,
    sourceUrl: t.post.permalink ? `https://www.reddit.com${t.post.permalink}` : `https://www.reddit.com/comments/${p.d.id}/`,
    postMedia, commentMedia, imagesNote: 'Picture files are in the images folder one level up from this file.',
    partOf: `post [${p.num}] of ${fmtInt(run.posts.length)} in a snapshot of r/${run.sr.name}; the list of posts is ../index.md`,
  });
  const pics = [...postMedia, ...commentMedia];
  const files = pictureCounts(pics).files;
  const { md: text, stats } = fillSizeLine(md, files ? ` · plus ${fmtInt(files)} picture file${files === 1 ? '' : 's'} in ../images/` : '');
  await saveText(`${folder}/${p.file}`, text, 'text/markdown');
  totals.lines += stats.lines;
  totals.words += stats.words;
  totals.chars += stats.chars;
  const lo = R.leftover(t);
  return { ok: true, comments: t.index.size, pictures: files, partial: !!got.stopped || lo.ids > 0 || lo.threads > 0 };
}

// A subreddit run asks Reddit from inside the tab it started in. If that tab has left Reddit,
// wait (up to LIMITS.tabWaitMs) for it to come back. Returns 'ok', 'closed' or 'away'.
async function waitForRedditTab(tabId) {
  const onReddit = (u) => { try { return /(^|\.)reddit\.com$/i.test(new URL(u).hostname); } catch { return false; } };
  const until = Date.now() + LIMITS.tabWaitMs;
  let told = false;
  for (;;) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return 'closed';
    if (onReddit(t.url)) return 'ok';
    if (stopRequested) return 'ok'; // let the caller see the stop
    if (Date.now() > until) return 'away';
    if (!told && !onReddit(t.url)) {
      told = true;
      await step('Waiting for the tab RedAnt started in to go back to Reddit…');
    }
    await sleep(2000);
  }
}

// ---------------------------------------------------------------- Reddit profile

async function snapshotProfile(tab, who) {
  await step(`Reading u/${who.name}'s profile…`);
  const pr = P.newProfile(who);
  const raw = { source: cleanUrl(tab.url), fetched: [] };
  try {
    const url = P.aboutUrl(who);
    const about = await redditJson(tab.id, url);
    raw.fetched.push({ url, data: about });
    P.ingestAbout(pr, about);
  } catch (e) {
    await step(`Couldn't read the account summary (${e.message}). Carrying on with the history.`);
  }

  let stopped = false;
  let stoppedNote = '';
  for (let page = 0; page < LIMITS.profilePages; page++) {
    if (page > 0) await sleep(LIMITS.requestGapMs);
    const url = P.listingUrl(who, pr.after);
    let data;
    try {
      data = await redditJson(tab.id, url);
    } catch (e) {
      if (page === 0) {
        if (pr.about?.is_suspended) throw new Error('Reddit says this account is suspended, so its history is hidden.');
        await step(`Reddit's data view didn't work (${e.message}). Saving the page as it looks instead.`);
        return snapshotPage(tab);
      }
      await step(`Reddit stopped answering after ${page} pages (${e.message}). Keeping what we have.`);
      stopped = true;
      stoppedNote = `Reddit stopped answering after ${page} page${page === 1 ? '' : 's'}, so older items are not included.`;
      break;
    }
    raw.fetched.push({ url, data });
    const added = P.ingestPage(pr, data);
    await step(`Loaded ${fmtInt(pr.items.length)} posts and comments…`);
    if (!pr.after || !added) break;
    if (page === LIMITS.profilePages - 1) stopped = true;
  }

  const folder = makeFolder(['reddit', 'u', who.name]);
  const media = P.collectProfileMedia(pr, LIMITS.pictureCandidates);
  await step('Saving the raw data (raw.json)…');
  await saveText(`${folder}/raw.json`, JSON.stringify(raw), 'application/json');
  await savePictureList(media, folder, 'pic', LIMITS.profilePictures, newPictureBook());
  const md = P.renderProfile(pr, {
    version: VERSION, capturedAt: utcStamp(), sourceUrl: cleanUrl(tab.url), stopped, stoppedNote,
    maxPages: LIMITS.profilePages, media,
  });
  const posts = pr.items.filter((it) => it.kind === 't3').length;
  return saveSnapshot(folder, md, media,
    `u/${who.name}: ${fmtInt(posts)} posts, ${fmtInt(pr.items.length - posts)} comments, ${pictureSummary(media)}`);
}

const redditJson = (tabId, url) => withRedditRetries(() => tabFetchJson(tabId, url));
const redditFeed = (tabId, url) => withRedditRetries(() => tabFetchFeed(tabId, url));

async function withRedditRetries(ask) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await ask();
      // Reddit says how many requests are left in its current window; if they're about used up,
      // wait for the window to reset instead of getting refused.
      if (r.remaining != null && r.remaining < 2 && r.reset > 0) {
        const wait = Math.min(r.reset, 600) + 1;
        await step(`Pausing ${wait} seconds: Reddit's request allowance resets then.`);
        await sleep(wait * 1000);
      }
      return r.data;
    } catch (e) {
      if (e.status === 429 && attempt < 5) {
        const wait = e.reset > 0 ? Math.min(e.reset, 600) + 1 : [6, 15, 30, 60][attempt - 1];
        await step(`Reddit asked us to slow down. Waiting ${wait} seconds…`);
        await sleep(wait * 1000);
        continue;
      }
      if (e.transient && attempt < 3) {
        await sleep(3000 * attempt);
        continue;
      }
      throw e;
    }
  }
}

// The request is made from inside the Reddit tab, so it goes out exactly like your own browsing does.
async function tabFetchJson(tabId, url) {
  let r;
  try {
    r = await runInTab(tabId, async (u) => {
      try {
        const res = await fetch(u, { credentials: 'include', headers: { Accept: 'application/json' } });
        return {
          status: res.status, text: await res.text(),
          remaining: res.headers.get('x-ratelimit-remaining'), reset: res.headers.get('x-ratelimit-reset'),
        };
      } catch (e) {
        return { status: 0, error: String(e) };
      }
    }, [url]);
  } catch (e) {
    throw tabError(e);
  }
  if (!r) throw tabError(null);
  if (r.status !== 200) throw httpError(r);
  let data;
  try {
    data = JSON.parse(r.text);
  } catch {
    throw new Error('got a web page instead of data (blocked, or a login wall)');
  }
  return { data, remaining: num(r.remaining), reset: num(r.reset) };
}

// The subreddit's own page (or its next piece), read in the tab: { posts, next, pieces }.
async function tabFetchFeed(tabId, url) {
  let r;
  try {
    r = await runInTab(tabId, readRedditFeed, [url]);
  } catch (e) {
    throw tabError(e);
  }
  if (!r) throw tabError(null);
  if (r.status !== 200) throw httpError(r);
  return { data: r, remaining: num(r.remaining), reset: num(r.reset) };
}

const num = (x) => (x == null || x === '' || !isFinite(Number(x)) ? null : Number(x));

function tabError(e) {
  const err = new Error(e ? `couldn't use the tab (${e.message})` : 'no answer from the tab');
  err.tabGone = !!e && /no tab with id/i.test(String(e.message));
  err.transient = !err.tabGone;
  return err;
}

// For a refusal, keep what Reddit said: its reason ("private", ...) or the title of the page it sent.
function httpError(r) {
  const said = [401, 403, 404].includes(r.status) ? refusalDetail(r.text) : null;
  const err = new Error(r.status ? `HTTP ${r.status}${said?.text ? ` — Reddit said: "${said.text}"` : ''}` : (r.error || 'network error'));
  err.status = r.status;
  err.reason = said?.reason || '';
  err.reset = num(r.reset);
  err.transient = !r.status;
  return err;
}

function refusalDetail(body) {
  const s = String(body || '');
  try {
    const j = JSON.parse(s);
    const text = [j.reason, j.message].filter((x) => typeof x === 'string' && x).join(': ');
    return { reason: typeof j.reason === 'string' ? j.reason.toLowerCase() : '', text };
  } catch { /* a web page, not data */ }
  const title = s.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || '';
  const words = s.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
  const text = (title.trim() ? title : words).replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
  return { reason: '', text: text.length > 160 ? `${text.slice(0, 157)}…` : text };
}

async function runInTab(tabId, func, args = []) {
  const res = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return res?.[0]?.result;
}

// ---------------------------------------------------------------- any other page

async function snapshotPage(tab) {
  await step('Reading the page…');
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['vendor/Readability.js', 'vendor/turndown.js', 'vendor/turndown-plugin-gfm.js'],
    });
  } catch (e) {
    throw new Error(`Chrome wouldn't let RedAnt read this page (${e.message}).`);
  }
  const page = await runInTab(tab.id, extractPage);
  if (!page) throw new Error('Could not read this page.');
  let host = '';
  try { host = new URL(tab.url).hostname.replace(/^www\./, ''); } catch { /* keep empty */ }
  const folder = makeFolder([host, page.title || tab.title]);
  const pics = page.images.slice(0, LIMITS.pictureCandidates);
  await savePictureList(pics, folder, 'img', LIMITS.pagePictures, newPictureBook());
  const body = String(page.markdown || '').replace(/REDANT_IMG_(\d+)/g, (_all, n) => {
    const m = page.images[Number(n)];
    if (!m) return '';
    return m.result?.ok ? m.result.file : m.url;
  });
  const md = renderPage(page, { body, version: VERSION, capturedAt: utcStamp(), url: cleanUrl(tab.url), tabTitle: tab.title });
  return saveSnapshot(folder, md, pics, `${page.mode === 'reader' ? 'main text' : 'full page text'}, ${pictureSummary(pics)}`);
}

async function snapshotPdf(tab) {
  await step('Saving the PDF…');
  const name = decodeURIComponent(baseName(new URL(tab.url).pathname)).replace(/\.pdf$/i, '');
  const folder = makeFolder(['pdf', name || tab.title]);
  const r = await offscreen({ type: 'blobFromUrl', url: tab.url, allowPdf: true });
  let item;
  if (r.ok && r.ext === 'pdf') {
    try { item = await downloadTo(r.blobUrl, `${folder}/document.pdf`); } finally { offscreen({ type: 'revoke', blobUrl: r.blobUrl }).catch(() => {}); }
  } else {
    item = await downloadTo(tab.url, `${folder}/document.pdf`);
  }
  return { path: item.filename, downloadId: item.id, stats: null, summary: 'PDF saved as it is' };
}

// ---------------------------------------------------------------- saving files

// Save a list of pictures, skipping repeats (see lib/pictures.js). `max` = new files allowed.
// o.link: how the markdown file reaches the images folder ('' = it's next to it, '../' = one level up).
async function savePictureList(list, folder, prefix, max, book, o = {}) {
  return savePictures(list, {
    folder, prefix, max, book,
    fetchPic, writePic: (f, rel) => writePic(f, rel, o.link || ''), discard: discardPic,
    progress: (i, n) => step(`${o.label || ''}Saving pictures ${i}/${n}…`),
  });
}

// Fetch a picture and check what it really is (so it's saved with the right extension), trying the
// full-size address first and the preview address second.
async function fetchPic(media) {
  const candidates = [media.url, media.fallback].filter(Boolean);
  let lastError = 'no address';
  let onlyNetworkErrors = true;
  for (const url of candidates) {
    let r;
    try {
      r = await offscreen({ type: 'blobFromUrl', url });
    } catch (e) {
      r = { ok: false, kind: 'error', error: e.message };
    }
    if (r.ok) return { ok: true, from: url, blobUrl: r.blobUrl, ext: r.ext, hash: r.hash, bytes: r.bytes };
    lastError = r.error;
    if (r.kind !== 'network') onlyNetworkErrors = false;
  }
  // Last try, only if the site refused our direct request: let Chrome download it like a normal click.
  if (onlyNetworkErrors && candidates.length) {
    const ext = extFromUrl(candidates[0]);
    if (ext) return { ok: true, from: candidates[0], direct: true, ext };
  }
  return { ok: false, error: lastError };
}

async function writePic(f, relNoExt, link = '') {
  try {
    const item = await downloadTo(f.direct ? f.from : f.blobUrl, `${relNoExt}.${f.ext}`);
    return { ok: true, file: `${link}images/${baseName(item.filename)}` };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    discardPic(f);
  }
}

function discardPic(f) {
  if (f.blobUrl) offscreen({ type: 'revoke', blobUrl: f.blobUrl }).catch(() => {});
}

async function saveText(rel, text, mime, keep) {
  const r = await offscreen({ type: 'blobFromText', text, mime });
  if (!r.ok) throw new Error(`couldn't prepare ${baseName(rel)}: ${r.error}`);
  try {
    return await downloadTo(r.blobUrl, rel, keep);
  } finally {
    offscreen({ type: 'revoke', blobUrl: r.blobUrl }).catch(() => {});
  }
}

// keep = leave it in Chrome's download list. A subreddit run saves thousands of files, so it
// takes them off the list (the files stay) and keeps only index.md there.
async function downloadTo(url, rel, keep = !quietDownloads) {
  const id = await chrome.downloads.download({ url, filename: rel, conflictAction: 'uniquify', saveAs: false });
  const item = await waitDownload(id);
  if (!item || item.state !== 'complete') {
    throw new Error(`download ${item?.state || 'failed'}${item?.error ? ` (${item.error})` : ''}`);
  }
  if (!keep) chrome.downloads.erase({ id }).catch(() => {});
  return item; // item.filename is the full path on disk
}

function waitDownload(id, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    let finished = false;
    const finish = async () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(onChanged);
      const [item] = await chrome.downloads.search({ id });
      resolve(item);
    };
    const onChanged = (d) => {
      if (d.id === id && d.state && (d.state.current === 'complete' || d.state.current === 'interrupted')) finish();
    };
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      chrome.downloads.onChanged.removeListener(onChanged);
      chrome.downloads.cancel(id).catch(() => {});
      resolve({ state: 'timed out' });
    }, timeoutMs);
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.search({ id }).then(([item]) => {
      if (item && (item.state === 'complete' || item.state === 'interrupted')) finish();
    });
  });
}

// ---------------------------------------------------------------- helper page (files + clipboard)

let creatingOffscreen = null;

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['BLOBS', 'CLIPBOARD'],
      justification: 'Turn saved text and pictures into files, and copy the saved file path.',
    }).catch((e) => {
      if (!/single offscreen|already/i.test(String(e?.message))) throw e;
    }).finally(() => {
      creatingOffscreen = null;
    });
  }
  await creatingOffscreen;
}

async function offscreen(msg) {
  await ensureOffscreen();
  const r = await chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
  if (r === undefined) throw new Error('the file helper did not answer');
  return r;
}

async function copyText(text) {
  try {
    const r = await offscreen({ type: 'copy', text });
    return !!r?.ok;
  } catch {
    return false;
  }
}
