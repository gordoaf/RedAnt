// Whole snapshots run through the real background worker against the pretend Chrome and Reddit in
// flow.html. A subreddit's posts are listed from its own pages (the way they load as you scroll);
// Reddit's post list as data is only a backup. Covered: complete, stopped, past Reddit's ~1,000-post
// list, refused, the data backup, and a single thread.
// Static import on purpose: headless Chrome's fast-forward clock doesn't wait for on-demand imports.
import '../background.js';
import { textStats, fromEpoch } from '../lib/util.js';

const fx = window.__fx;
const lines = [];
let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; lines.push(`PASS ${name}`); } else { fail++; lines.push(`FAIL ${name}${detail ? ' :: ' + String(detail).slice(0, 600) : ''}`); }
}
const NL = String.fromCharCode(10);

const nowS = Math.floor(Date.now() / 1000);
const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return localDate(d); };
const midnight = (text) => { const [y, m, d] = text.split('-').map(Number); return new Date(y, m - 1, d).getTime() / 1000; };

// Reddit's data (threads, and the post list when used as a backup)
const listing = (children, after = null) => ({ json: { kind: 'Listing', data: { after, children } } });
const post = (id, at, extra = {}) => ({ kind: 't3', data: {
  id, name: `t3_${id}`, title: `Post ${id}`, author: 'poster', subreddit: 'ExampleSub', subreddit_name_prefixed: 'r/ExampleSub',
  score: 10, num_comments: 2, created_utc: at, permalink: `/r/ExampleSub/comments/${id}/post_${id}/`, selftext: `Body of ${id}`,
  is_self: true, ...extra } });
const cm = (id, parent, body) => ({ kind: 't1', data: {
  id, name: `t1_${id}`, parent_id: parent, author: 'commenter', body, score: 1, created_utc: nowS - 100, depth: 0 } });
const moreKids = (parent, ids) => ({ kind: 'more', data: { id: ids[0], name: `t1_${ids[0]}`, parent_id: parent, count: ids.length, depth: 0, children: ids } });
const thread = (p, comments = []) => ({ json: [
  { kind: 'Listing', data: { children: [p] } },
  { kind: 'Listing', data: { children: comments } },
] });
const threadPath = (id) => `/comments/${id}/.json?raw_json=1&limit=500`;
const DATA_LIST = '/r/ExampleSub/new.json?limit=100&raw_json=1';

// Reddit's page (the list of posts, and its "load more" pieces)
const iso = (sec) => new Date(sec * 1000).toISOString().replace('Z', '000+0000');
const sp = (id, at, extra = '', title = `Post ${id}`) => `<shreddit-post id="t3_${id}" permalink="/r/ExampleSub/comments/${id}/post_${id}/" ` +
  `post-title="${title}" author="poster" subreddit-prefixed-name="r/ExampleSub" score="10" comment-count="2" ` +
  `created-timestamp="${iso(at)}" post-type="text" ${extra}></shreddit-post>`;
const piece = (src) => `<faceplate-partial loading="lazy" src="${src.replace(/&/g, '&amp;')}"></faceplate-partial>`;
const more = (after, sort = 'new') => `/svc/shreddit/community-more-posts/${sort}/?after=${after}&t=DAY&name=ExampleSub`;
const header = '<shreddit-subreddit-header display-name="ExampleSub" description="Examples only" subscribers="42"></shreddit-subreddit-header>';
const blockPage = '<html><head><style>p{}</style></head><body><p>You&#39;ve been blocked by network security.</p><script>x()</script></body></html>';
const blockedTitle = '<html><head><title>Blocked</title></head></html>';

function start(msg) {
  fx.listeners[0]({ type: 'start', tabId: fx.tab.id, ...msg }, {}, () => {});
}
async function finished() {
  for (let i = 0; i < 20000; i++) {
    const j = fx.session.lastJob;
    if (j && j.status !== 'running') return j;
    await new Promise((r) => setTimeout(r, 50));
  }
  return fx.session.lastJob;
}
const fileEnding = (end) => [...fx.files.keys()].find((k) => k.endsWith(end));
const textOf = (end) => { const k = fileEnding(end); const v = k ? fx.files.get(k) : null; return typeof v === 'string' ? v : ''; };
const exactSize = (md) => {
  const s = textStats(md);
  return md.split('\n')[2] === `**Size of this file:** ${s.lines.toLocaleString('en-US')} lines · ${s.words.toLocaleString('en-US')} words · ` +
    `${s.chars.toLocaleString('en-US')} characters` + (md.split('\n')[2].match(/ · plus .*$/)?.[0] || '');
};
const asksForDataList = () => fx.requests.some((r) => /\.json\?limit=/.test(r) || /about\.json/.test(r));

// The pretend subreddit used by most runs: 4 posts since the chosen date (one older post and an old
// pinned post at the top that must be left out, plus an ad), one post Reddit refuses, one that hits
// "slow down" first. Its page is served; its post list as data is there too, for the backup runs.
function exampleSub(sinceText) {
  const since = midnight(sinceText);
  fx.routes.set('/r/ExampleSub/new/', { text: `<html><body>${header}<shreddit-feed>${sp('pinold', since - 100 * 86400)}` +
    '<shreddit-ad-post post-title="An ad"></shreddit-ad-post>' + sp('p1', nowS - 3600) + sp('p2', nowS - 7200) + sp('p3', nowS - 10800) +
    `${piece(more('A1'))}</shreddit-feed><img src="https://x.example/a.png"></body></html>` });
  fx.routes.set(more('A1'), { text: sp('p4', nowS - 86400) + sp('p5', since - 3600) + piece(more('A2')) });
  fx.routes.set(DATA_LIST, listing([
    post('pin', since - 100 * 86400, { stickied: true }), post('p1', nowS - 3600), post('p2', nowS - 7200), post('p3', nowS - 10800)], 't3_p3'));
  fx.routes.set(`${DATA_LIST}&after=t3_p3`, listing([post('p4', nowS - 86400), post('p5', since - 3600)], 't3_p5'));
  fx.routes.set(threadPath('p1'), thread(post('p1', nowS - 3600, { is_self: false, url: 'https://i.redd.it/shared1.jpg', post_hint: 'image' }),
    [cm('c1', 't3_p1', 'First!'), moreKids('t3_p1', ['m1'])]));
  fx.routes.set('/comments/p1/_/m1/.json?raw_json=1&limit=500',
    thread(post('p1', nowS - 3600), [cm('m1', 't3_p1', 'Late to this https://i.redd.it/cpic.png')]));
  fx.routes.set(threadPath('p2'), { status: 500, text: 'oops' });
  fx.routes.set(threadPath('p3'), thread(post('p3', nowS - 10800, { is_self: false, url: 'https://i.redd.it/shared1.jpg', post_hint: 'image' })));
  let p4calls = 0;
  fx.routes.set(threadPath('p4'), () => (++p4calls === 1 ? { status: 429, text: 'slow down', reset: 2 }
    : { ...thread(post('p4', nowS - 86400), [cm('d1', 't3_p4', 'ok')]), remaining: 1, reset: 3 }));
}

try {
  check('background registered its message listener', fx.listeners.length === 1, fx.listeners.length);
  check('a fresh start lets the computer sleep (clears a keep-awake left by an interrupted job)', fx.powerAll.join() === 'allow sleep', fx.powerAll.join());

  // ---- 1. a subreddit back to a date, start to finish
  fx.reset();
  const since1 = daysAgo(3);
  exampleSub(since1);
  start({ since: since1 });
  let job = await finished();
  const idx = textOf('/index.md');
  const folder = (fileEnding('/index.md') || '').replace(/\/index\.md$/, '');
  check('sub: finished and copied the index path', job.status === 'done' && /\\index\.md$/.test(job.path) && job.copied, JSON.stringify(job).slice(0, 400));
  check('sub: folder name', new RegExp(`^RedAnt/\\d{4}-\\d{2}-\\d{2}_\\d{6}_reddit_r-ExampleSub_since-${since1}$`).test(folder), folder);
  check('sub: summary', job.summary === 'r/ExampleSub: 3 posts, 3 comments, 2 pictures, 1 not saved', job.summary);
  check('sub: listed from the page, followed "load more" until the date, no further', fx.requests.includes('/r/ExampleSub/new/') &&
    fx.requests.includes(more('A1')) && !fx.requests.includes(more('A2')) && !fx.requests.some((r) => /comments\/(p5|pinold)\//.test(r) || /top/.test(r)),
    fx.requests.join(NL));
  check('sub: never asked for the post list or the summary as data', !asksForDataList(), fx.requests.join(NL));
  check('sub: files', !!fileEnding('/posts/001_Post-p1.md') && !fileEnding('/posts/002_Post-p2.md') && !!fileEnding('/posts/003_Post-p3.md') &&
    !!fileEnding('/posts/004_Post-p4.md') && !!fileEnding('/images/001_post_01.jpg') && !!fileEnding('/images/001_comment_01.jpg') &&
    !fileEnding('/images/003_post_01.jpg') && fx.collisions.length === 0, [...fx.files.keys()].join(NL));
  check('sub: index facts (summary from the page header)', idx.includes('- **Subreddit:** r/ExampleSub\n') && idx.includes('- **About:** Examples only') &&
    idx.includes('- **Members:** 42') && idx.includes('- **Found:** 4 posts\n') && idx.includes('- **Saved:** 3 posts with 3 comments and 2 picture files') &&
    idx.includes('- **Not saved:** 1 post, marked NOT SAVED below') && idx.includes(`- **Note:** This is every post Reddit lists from ${since1} on.`) &&
    !idx.includes('How the list was read') && !idx.includes('pinold') && !idx.includes('An ad'), idx);
  check('sub: index post lines', idx.includes('- **[1]** Post p1 · ') && idx.includes('2 comments saved · 2 pictures → posts/001_Post-p1.md') &&
    idx.includes('→ NOT SAVED (HTTP 500) · https://www.reddit.com/r/ExampleSub/comments/p2/post_p2/') &&
    idx.includes('0 comments saved · 1 picture → posts/003_Post-p3.md') && idx.includes('1 comment saved → posts/004_Post-p4.md'), idx);
  check('sub: index size line exact', exactSize(idx), idx.split('\n')[2]);
  const totalLine = idx.match(/All post files together:\*\* ([\d,]+) lines · ([\d,]+) words · ([\d,]+) characters/);
  const sum = ['001_Post-p1.md', '003_Post-p3.md', '004_Post-p4.md'].map((f) => textStats(textOf(f)))
    .reduce((a, s) => ({ lines: a.lines + s.lines, words: a.words + s.words, chars: a.chars + s.chars }), { lines: 0, words: 0, chars: 0 });
  check('sub: total size of the post files is exact', totalLine && totalLine.slice(1).join() === [sum.lines, sum.words, sum.chars].map((n) => n.toLocaleString('en-US')).join(),
    JSON.stringify([totalLine && totalLine.slice(1), sum]));
  const p1 = textOf('001_Post-p1.md');
  document.getElementById('sample').textContent = `${idx}${NL}=====${NL}${p1}`;
  check('sub: post file has the "load more" comment and its picture one level up', p1.includes('[2] u/commenter') &&
    p1.includes('Late to this [picture: ../images/001_comment_01.jpg]') && p1.includes("1. ../images/001_post_01.jpg — the post's picture"), p1);
  check('sub: post file says where it belongs and where pictures are', p1.includes('- **Part of:** post [1] of 4 in a snapshot of r/ExampleSub; the list of posts is ../index.md') &&
    p1.includes('one level up from this file') && p1.includes('- **Source:** https://www.reddit.com/r/ExampleSub/comments/p1/post_p1/'), p1.slice(0, 1500));
  check('sub: post file size line exact (with picture count)', exactSize(p1) && p1.split('\n')[2].endsWith(' · plus 2 picture files in ../images/'), p1.split('\n')[2]);
  check('sub: a picture seen in an earlier post is not saved again', textOf('003_Post-p3.md').includes('../images/001_post_01.jpg (same picture as an earlier one)'));
  check('sub: waited out "slow down" and the request allowance', fx.requests.filter((r) => r === threadPath('p4')).length === 2 &&
    job.log.some((l) => /Reddit asked us to slow down\. Waiting 3 seconds/.test(l)) && job.log.some((l) => /Pausing 4 seconds/.test(l)), job.log.join(NL));
  check('sub: only index.md left in the download list', fx.erased.length === fx.files.size - 1 && !fx.erased.some((f) => f.endsWith('index.md')),
    JSON.stringify([fx.erased.length, fx.files.size]));
  check('sub: download bubble back on, tab kept awake then released', fx.uiOptions.at(-1) === true &&
    fx.tabUpdates.some((u) => u.autoDiscardable === false) && fx.tabUpdates.at(-1).autoDiscardable === true, JSON.stringify([fx.uiOptions, fx.tabUpdates]));
  check('sub: kept the computer and screen awake, then let it sleep', fx.power.join() === 'keep display awake,allow sleep', fx.power.join());
  check('sub: progress shows post count and time left', job.log.some((l) => /Post 2 of 4 \((under a minute|about \d+ min) left\): reading/.test(l)), job.log.join(NL));
  check('sub: details say what the page held', job.log.some((l) => l.includes('Reddit\'s page had 4 posts and a "load more" piece.')), job.log.join(NL));
  check('sub: no junk values', !/undefined|NaN|\[object /.test(idx + p1));
  check("sub: never used Reddit's own load-more request", !fx.requests.some((r) => /morechildren|\/api\//.test(r)), fx.requests.join(NL));

  // ---- 1b. Reddit refuses a request for more comments: the run stops asking, and says so
  fx.reset();
  exampleSub(since1);
  fx.routes.set('/comments/p1/_/m1/.json?raw_json=1&limit=500', { status: 403, text: blockPage });
  fx.routes.set(threadPath('p4'), thread(post('p4', nowS - 86400), [cm('d1', 't3_p4', 'ok'), moreKids('t3_p4', ['m4'])]));
  fx.routes.set('/comments/p4/_/m4/.json?raw_json=1&limit=500', thread(post('p4', nowS - 86400), [cm('m4', 't3_p4', 'late')]));
  start({ since: since1 });
  job = await finished();
  const ridx = textOf('/index.md');
  const rp1 = textOf('001_Post-p1.md');
  const rp4 = textOf('004_Post-p4.md');
  check('refused: asked once, never again in the run', fx.requests.filter((r) => /\/_\//.test(r)).join() === '/comments/p1/_/m1/.json?raw_json=1&limit=500',
    fx.requests.join(NL));
  check('refused: every post still saved', job.status === 'done' && !!rp1 && !!rp4 && ridx.includes('- **Saved:** 3 posts'), ridx.slice(0, 1500));
  check('refused: index says from which post', ridx.includes('- **Comments cut short:** Reddit refused RedAnt\'s requests for more comments at post [1] ' +
    '(HTTP 403 — Reddit said: "You\'ve been blocked by network security."), so RedAnt stopped asking.'), ridx.match(/Comments cut short.*/)?.[0] || ridx.slice(0, 1500));
  check('refused: post lines say not all loaded', ridx.includes('1 comment saved (not all could be loaded) · 1 picture → posts/001_Post-p1.md') &&
    ridx.includes('1 comment saved (not all could be loaded) → posts/004_Post-p4.md'), ridx);
  check('refused: post files say why', rp1.includes('about 1 comment behind "load more" links (plus any replies to them). Reddit refused') &&
    rp4.includes('Reddit refused RedAnt\'s requests for more comments (HTTP 403'), rp1.match(/Some replies.*/)?.[0] + ' || ' + rp4.match(/Some replies.*/)?.[0]);
  check('refused: details say it once', job.log.filter((l) => /won't ask for more comments again/.test(l)).length === 1, job.log.join(NL));

  // ---- 2. the Stop button: keeps what's saved, lists the rest
  fx.reset();
  exampleSub(since1);
  fx.onDownload = (name) => {
    if (/\/posts\/001_/.test(name)) fx.listeners[0]({ type: 'stop' }, {}, () => {});
  };
  start({ since: since1 });
  job = await finished();
  const sidx = textOf('/index.md');
  check('stop: finished with an index', job.status === 'done' && !!sidx, JSON.stringify(job).slice(0, 300));
  check('stop: says so and lists the rest', sidx.includes('- **Stopped:** You stopped RedAnt after 1 of 4 posts. The rest are listed below as NOT SAVED.') &&
    sidx.includes('→ NOT SAVED (RedAnt stopped before this post) · https://www.reddit.com/r/ExampleSub/comments/p4/post_p4/') &&
    !fx.requests.includes(threadPath('p2')), sidx);
  check('stop: popup was told', job.stopping === true && job.log.some((l) => /Stopping after the post being saved now/.test(l)));

  // ---- 3. a busy subreddit: the newest posts run out (~1,000) before the date, top lists fill in
  fx.reset();
  const since3 = daysAgo(20);
  const s3 = midnight(since3);
  for (let pg = 0; pg < 40; pg++) {
    let html = '';
    for (let i = 0; i < 25; i++) html += sp(`n${pg * 25 + i}`, nowS - 60 * (pg * 25 + i + 1));
    if (pg < 39) html += piece(more(`B${pg + 1}`));
    fx.routes.set(pg ? more(`B${pg}`) : '/r/ExampleSub/new/', { text: html });
  }
  fx.routes.set('/r/ExampleSub/top/?t=week', { text: sp('n5', nowS - 360) + sp('w1', nowS - 5 * 86400) });
  fx.routes.set('/r/ExampleSub/top/?t=month', { text: sp('mo1', nowS - 15 * 86400) + sp('mo2', s3 - 5 * 86400) });
  fx.fallback = (path) => { const m = path.match(/^\/comments\/(\w+)\/\.json/); return m ? thread(post(m[1], nowS - 60)) : null; };
  fx.onDownload = (name) => {
    if (/\/posts\/0001_/.test(name)) fx.listeners[0]({ type: 'stop' }, {}, () => {});
  };
  start({ since: since3 });
  job = await finished();
  const bidx = textOf('/index.md');
  check('busy: read all 40 pieces, then the week and month top pages, not year/all', fx.requests.includes(more('B39')) &&
    fx.requests.includes('/r/ExampleSub/top/?t=week') && fx.requests.includes('/r/ExampleSub/top/?t=month') &&
    !fx.requests.some((r) => /t=(year|all)/.test(r)) && !asksForDataList(), fx.requests.filter((r) => !/comments/.test(r)).join(NL));
  check('busy: found 1,000 + 2 (repeat and too-old left out)', bidx.includes("- **Found:** 1,002 posts (2 of them only through Reddit's top-post lists)"), bidx.slice(0, 1500));
  check('busy: note says how far the list reached and what may be missing',
    bidx.includes(`Reddit only lists a subreddit's newest ~1,000 posts, and here they reach back only to ${fromEpoch(nowS - 60 * 1000)}.`) &&
    bidx.includes('(the past week, the past month)'), bidx.match(/Note:.*/)?.[0]);
  check('busy: progress names the lists plainly', job.log.some((l) => /Checking its top posts of the past week…/.test(l)) &&
    job.log.some((l) => /Checking its top posts of the past month…/.test(l)), job.log.join(NL));
  check('busy: 4-digit file numbers + top-list posts marked', !!fileEnding('/posts/0001_Post-n0.md') &&
    bidx.includes("found in Reddit's top posts of the past week") && bidx.includes("found in Reddit's top posts of the past month"), [...fx.files.keys()].join(NL));

  // ---- 4. a subreddit Reddit won't list: the page is refused, so try the data backup; name the
  // cause only when Reddit gives one
  fx.reset();
  fx.routes.set('/r/ExampleSub/new/', { status: 403, text: blockedTitle });
  fx.routes.set(DATA_LIST, { status: 403, json: { reason: 'private', message: 'Forbidden', error: 403 } });
  start({ since: since1 });
  job = await finished();
  check('refused (private): says so, nothing saved', job.status === 'error' && job.error === "Reddit says r/ExampleSub is private, so its posts can't be listed." &&
    fx.files.size === 0, job.error);
  check('refused: the page refusal is in the details', job.log.some((l) => l.includes(
    `Couldn't read the subreddit's page (HTTP 403 — Reddit said: "Blocked"). Asking Reddit for the post list as data instead…`)), job.log.join(NL));
  fx.reset();
  fx.routes.set('/r/ExampleSub/new/', { status: 403, text: blockedTitle });
  fx.routes.set(DATA_LIST, { status: 403, text: blockPage });
  start({ since: since1 });
  job = await finished();
  check('refused (both): shows what Reddit sent for each, no guessing', job.status === 'error' &&
    job.error === `Reddit refused to list r/ExampleSub's posts (HTTP 403 — Reddit said: "You've been blocked by network security."). ` +
      `Before that, its page couldn't be read either (HTTP 403 — Reddit said: "Blocked").`, job.error);
  check('refused: still lets the computer sleep afterwards', fx.power.join() === 'keep display awake,allow sleep', fx.power.join());

  // ---- 5. a subreddit with no date (e.g. an old popup) asks for one
  fx.reset();
  start({});
  job = await finished();
  check('no date: asks to pick one', job.status === 'error' && /choose how far back to go/.test(job.error), job.error);

  // ---- 6. the page shows nothing RedAnt recognises: the data backup takes over
  fx.reset();
  exampleSub(since1);
  fx.routes.set('/r/ExampleSub/new/', { text: '<html><body><p>Something new</p></body></html>' });
  start({ since: since1 });
  job = await finished();
  const didx = textOf('/index.md');
  check('backup: finished from the data list', job.status === 'done' && job.summary === 'r/ExampleSub: 3 posts, 3 comments, 2 pictures, 1 not saved' &&
    fx.requests.includes(`${DATA_LIST}&after=t3_p3`), JSON.stringify(job).slice(0, 400));
  check('backup: details say why', job.log.some((l) => l.includes('no "load more" piece (pieces seen: none)')) &&
    job.log.some((l) => l.includes(`Couldn't read the subreddit's page (it showed no posts and no "load more" piece). Asking Reddit for the post list as data instead…`)),
    job.log.join(NL));
  check('backup: index says how the list was read', didx.includes("- **How the list was read:** as data from Reddit, because RedAnt couldn't read the subreddit's own page") &&
    didx.includes('- **Found:** 4 posts\n') && didx.includes(`- **Note:** This is every post Reddit lists from ${since1} on.`), didx.slice(0, 1800));

  // ---- 7. the page loads its posts after opening (first piece is only "load more"); titles with &, NSFW
  fx.reset();
  exampleSub(since1);
  const s7 = midnight(since1);
  fx.routes.set('/r/ExampleSub/new/', { text: `<html><body><shreddit-feed>${piece(more('L1'))}</shreddit-feed></body></html>` });
  fx.routes.set(more('L1'), { text: sp('p1', nowS - 3600, 'nsfw', 'Post p1 &amp; more') + sp('p2', nowS - 7200) + piece(more('L2')) });
  fx.routes.set(more('L2'), { text: sp('p3', nowS - 10800) + sp('p4', nowS - 86400) + sp('p5', s7 - 3600) + piece(more('L3')) });
  start({ since: since1 });
  job = await finished();
  const lidx = textOf('/index.md');
  check('lazy page: followed the pieces, found the 4 posts', job.status === 'done' && fx.requests.includes(more('L2')) && !fx.requests.includes(more('L3')) &&
    lidx.includes('- **Found:** 4 posts\n') && job.log.some((l) => l.includes('Reddit\'s page had 0 posts and a "load more" piece.')) && !asksForDataList(),
    fx.requests.join(NL));
  check('lazy page: title with & and NSFW flag', lidx.includes('- **[1]** Post p1 & more · ') && lidx.includes(' · NSFW → posts/001_Post-p1-more.md') &&
    textOf('001_Post-p1-more.md').includes('Late to this [picture: ../images/001_comment_01.jpg]'), lidx);

  // ---- 8. the page has posts but no times RedAnt can read, and the data list is refused: say so
  fx.reset();
  fx.routes.set('/r/ExampleSub/new/', { text: '<shreddit-post id="t3_q1" post-title="x"></shreddit-post>' });
  fx.routes.set(DATA_LIST, { status: 403, text: blockPage });
  start({ since: since1 });
  job = await finished();
  check('unreadable page + refused data: plain error naming both', job.status === 'error' && fx.files.size === 0 &&
    job.error.includes("Before that, its page couldn't be read either (it had 1 post but RedAnt couldn't read when they were posted)."), job.error);

  // ---- 9. the page stops offering more before the date: don't claim it's certain
  fx.reset();
  exampleSub(since1);
  fx.routes.set('/r/ExampleSub/new/', { text: sp('p3', nowS - 10800) + sp('p4', nowS - 86400) });
  start({ since: since1 });
  job = await finished();
  const eidx = textOf('/index.md');
  check('page ran out early: careful note + what the page held', job.status === 'done' &&
    eidx.includes("- **Note:** Reddit's page for this subreddit stopped offering more posts after 2 (back to ") &&
    eidx.includes('That usually means there are no older posts.') && job.log.some((l) => l.includes('no "load more" piece (pieces seen: none)')) && !asksForDataList(),
    (eidx.match(/Note:.*/) || [''])[0] + ' || ' + job.log.join(' / '));

  // ---- 10. a single thread still works the same way (same reading code)
  fx.reset();
  exampleSub(since1);
  fx.tab.url = 'https://www.reddit.com/r/ExampleSub/comments/p1/post_p1/';
  start({});
  job = await finished();
  const snap = textOf('/snapshot.md');
  check('thread: saved snapshot.md + raw.json', job.status === 'done' && /\\snapshot\.md$/.test(job.path) && !!fileEnding('/raw.json'), JSON.stringify(job).slice(0, 300));
  check('thread: loaded more comments, pictures next to the file', snap.includes('Late to this [picture: images/comment_01.jpg]') &&
    snap.includes("1. images/post_01.jpg — the post's picture") && snap.includes('next to this file') && !snap.includes('Part of'), snap);
  check('thread: raw.json has every request', (() => { try { return JSON.parse(textOf('/raw.json')).fetched.length === 2; } catch { return false; } })());
  check('thread: files stay in the download list', fx.erased.length === 0);
} catch (e) {
  fail++;
  lines.push(`CRASH ${e && e.stack ? e.stack : e}`);
}

lines.push(`SUMMARY pass=${pass} fail=${fail}`);
document.getElementById('results').textContent = lines.join('\n');
