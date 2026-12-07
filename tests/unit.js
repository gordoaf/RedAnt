// Unit tests for the pure logic. Run with: python tests/run_tests.py
import * as U from '../lib/util.js';
import * as R from '../lib/reddit.js';
import { renderPage } from '../lib/page.js';
import * as P from '../lib/profile.js';
import * as PIC from '../lib/pictures.js';
import * as S from '../lib/subreddit.js';
import * as F from './fixtures.js';

const lines = [];
let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; lines.push(`PASS ${name}`); } else { fail++; lines.push(`FAIL ${name}${detail ? ' :: ' + detail : ''}`); }
}
const clone = (x) => JSON.parse(JSON.stringify(x));
const bytes = (...a) => new Uint8Array(a.flat());
const str = (s) => Array.from(s, (c) => c.charCodeAt(0));
let rendered = '';

try {
  // ---- util
  check('slug basic', U.slug('My first month of trading (futures only) 5%!') === 'My-first-month-of-trading-futures-only-5');
  check('slug accents + cap', U.slug('Café déjà vu', 6) === 'Cafe-d', U.slug('Café déjà vu', 6));
  check('slug empty', U.slug('???') === '');
  check('fromEpoch', U.fromEpoch(1763500000) === '2025-11-18 21:06 UTC', U.fromEpoch(1763500000));
  check('fromEpoch bad', U.fromEpoch(null) === '' && U.fromEpoch(0) === '');
  check('fmtInt', U.fmtInt(1234) === '1,234' && U.fmtInt('45') === '45' && U.fmtInt('1.2k') === '1.2k' && U.fmtInt(null) === '');
  check('sniff jpg', U.sniffExt(bytes(0xff, 0xd8, 0xff, 0xe0)) === 'jpg');
  check('sniff png', U.sniffExt(bytes(0x89, str('PNG'), 0x0d, 0x0a, 0x1a, 0x0a)) === 'png');
  check('sniff webp behind .jpg', U.sniffExt(bytes(str('RIFF'), 0, 0, 0, 0, str('WEBP')), 'image/jpeg', 'https://x/a.jpg') === 'webp');
  check('sniff gif', U.sniffExt(bytes(str('GIF89a'))) === 'gif');
  check('sniff mp4', U.sniffExt(bytes(0, 0, 0, 0x18, str('ftypmp42'))) === 'mp4');
  check('sniff avif', U.sniffExt(bytes(0, 0, 0, 0x18, str('ftypavif'))) === 'avif');
  check('sniff html = not a picture', U.sniffExt(bytes(str('\n <!DOCTYPE html><html>')), 'image/jpeg') === null);
  check('sniff pdf', U.sniffExt(bytes(str('%PDF-1.7'))) === 'pdf');
  check('sniff by type', U.sniffExt(bytes(1, 2, 3, 4), 'image/png; charset=x') === 'png');
  check('sniff by url', U.sniffExt(bytes(1, 2, 3, 4), '', 'https://x.com/a/b.JPEG?x=1') === 'jpg');
  check('extFromUrl', U.extFromUrl('https://i.redd.it/x.png') === 'png' && U.extFromUrl('https://x.com/page') === null);
  check('baseName', U.baseName('C:\\Users\\a\\Downloads\\RedAnt\\f\\images\\post_01.png') === 'post_01.png');

  // ---- addresses
  const u1 = R.parseRedditUrl('https://www.reddit.com/r/Daytrading/comments/q1w2e3/my_first_month_of_trading/?share_id=AbC123&utm_medium=ios_app');
  check('url: shared post link', u1 && u1.postId === 'q1w2e3' && u1.commentId === null && u1.origin === 'https://www.reddit.com', JSON.stringify(u1));
  const u2 = R.parseRedditUrl('https://old.reddit.com/r/x/comments/abc/slug/def456/');
  check('url: old reddit comment permalink', u2 && u2.postId === 'abc' && u2.commentId === 'def456' && u2.origin === 'https://old.reddit.com', JSON.stringify(u2));
  const u3 = R.parseRedditUrl('https://www.reddit.com/r/x/comments/abc/comment/def/');
  check('url: new comment permalink', u3 && u3.commentId === 'def', JSON.stringify(u3));
  check('url: no slug', R.parseRedditUrl('https://www.reddit.com/comments/abc/')?.postId === 'abc');
  check('url: user post', R.parseRedditUrl('https://www.reddit.com/user/bob/comments/q1w2/x/')?.postId === 'q1w2');
  check('url: gallery', R.parseRedditUrl('https://www.reddit.com/gallery/zz9')?.postId === 'zz9');
  check('url: subreddit front page is not a post', R.parseRedditUrl('https://www.reddit.com/r/Daytrading/') === null);
  check('url: not reddit', R.parseRedditUrl('https://notreddit.com/r/x/comments/abc/') === null && R.parseRedditUrl('nonsense') === null);

  // ---- thread building
  const t = R.newThread(clone(F.initial));
  check('initial: 4 comments indexed', t.index.size === 4, String(t.index.size));
  check('initial: roots c1,c2', t.roots.map((n) => n.id).join() === 'c1,c2', t.roots.map((n) => n.id).join());
  check('initial: c1 children', t.index.get('c1').children.map((n) => n.id).join() === 'c1a,c1b');
  check('initial: pending = more + continue', t.pending.length === 2 && t.pending.some((p) => p.kind === 'continue' && p.parent === 't1_c1a'), JSON.stringify(t.pending));

  const r1 = R.takeNextRequest(t);
  check('next: shallowest first, a hidden top-level comment\'s own page', r1 && r1.kind === 'sub' && r1.id === 'c3' && r1.one, JSON.stringify(r1));
  check('url: a comment\'s own page', R.moreUrl('', 'abc123', r1) === '/comments/abc123/_/c3/.json?raw_json=1&limit=500', R.moreUrl('', 'abc123', r1));
  check('url: the thread itself', R.threadUrl('https://old.reddit.com', 'abc123') === 'https://old.reddit.com/comments/abc123/.json?raw_json=1&limit=500');
  check('url: never Reddit\'s own load-more request', !/morechildren|\/api\//.test(R.moreUrl('', 'p', r1) + R.moreUrl('', 'p', { kind: 'sort', sort: 'new' })));
  check('answer: 2 new comments', R.ingestAnswer(t, r1, clone(F.c3Page)) === 2);
  check('answer: c3a under c3', t.index.get('c3').children.map((n) => n.id).join() === 'c3a');
  const r2 = R.takeNextRequest(t);
  check('next: c4', r2 && r2.kind === 'sub' && r2.id === 'c4', JSON.stringify(r2));
  R.ingestAnswer(t, r2, clone(F.c4Page));
  check('answer: roots now c1,c2,c3,c4', t.roots.map((n) => n.id).join() === 'c1,c2,c3,c4', t.roots.map((n) => n.id).join());
  const r3 = R.takeNextRequest(t);
  check('next: c5', r3 && r3.kind === 'sub' && r3.id === 'c5', JSON.stringify(r3));
  t.failed.push({ ...r3, error: 'HTTP 500' }); // pretend it failed
  const r4 = R.takeNextRequest(t);
  check('next: reply hidden under c4 (c4 already read) = its own page, before the deeper chain', r4 && r4.kind === 'sub' && r4.id === 'c6' && r4.one, JSON.stringify(r4));
  R.ingestAnswer(t, r4, clone(F.c6Page));
  check('answer: c6 under c4', t.index.get('c4').children.map((n) => n.id).join() === 'c6');
  const r5 = R.takeNextRequest(t);
  check('next: continue thread = c1a\'s own page', r5 && r5.kind === 'sub' && r5.id === 'c1a' && r5.chain, JSON.stringify(r5));
  R.ingestAnswer(t, r5, clone(F.continueReply));
  check('continue: c1a not duplicated', t.index.get('c1').children.filter((n) => n.id === 'c1a').length === 1);
  check('continue: kept original c1a text', t.index.get('c1a').body.startsWith('Here you go'));
  check('continue: deep reply attached', t.index.get('c1a').children.map((n) => n.id).join() === 'c1a1');
  check('next: nothing left', R.takeNextRequest(t) === null);
  check('leftover counts the failed comment', JSON.stringify(R.leftover(t)) === '{"ids":1,"threads":0}', JSON.stringify(R.leftover(t)));

  let threw = false;
  try { R.ingestAnswer(t, r1, { json: { errors: [['RATELIMIT', 'slow down']] } }); } catch (e) { threw = /unexpected reply/.test(e.message); }
  check('answer: junk reply raises a clear error', threw);
  threw = false;
  try { R.newThread({ nope: 1 }); } catch { threw = true; }
  check('newThread rejects junk', threw);

  // q_many hidden top-level comments: the thread in other orders first, until one brings few new ones
  const q_many = Array.from({ length: 250 }, (_, i) => `id${i}`);
  const q_tops = (ids, extraMore = null) => [F.initial[0], { data: { children: [
    ...ids.map((id) => ({ kind: 't1', data: { id, parent_id: 't3_x', author: 'u', body: id, depth: 0, replies: '' } })),
    ...(extraMore ? [{ kind: 'more', data: { count: extraMore.length, parent_id: 't3_x', depth: 0, children: extraMore } }] : []),
  ] } }];
  const q_tb = R.newThread([F.initial[0], { data: { children: [{ kind: 'more', data: { count: 250, parent_id: 't3_x', depth: 0, children: q_many } }] } }]);
  const q_s1 = R.takeNextRequest(q_tb);
  check('sorts: first the thread sorted by new', q_s1 && q_s1.kind === 'sort' && q_s1.sort === 'new', JSON.stringify(q_s1));
  check('url: thread in another order', R.moreUrl('', 'x', q_s1) === '/comments/x/.json?raw_json=1&limit=500&sort=new');
  R.ingestAnswer(q_tb, q_s1, q_tops(q_many.slice(200), q_many.slice(0, 200))); // 50 new, and lists the rest again
  check('sorts: a re-listed "load more" joins the one already waiting', q_tb.pending.length === 1 && q_tb.pending[0].ids.length === 250, JSON.stringify(q_tb.pending.map((p) => p.ids.length)));
  const q_s2 = R.takeNextRequest(q_tb);
  check('sorts: then by old', q_s2 && q_s2.kind === 'sort' && q_s2.sort === 'old' && q_tb.pending[0].ids.length === 200, JSON.stringify(q_s2));
  R.ingestAnswer(q_tb, q_s2, q_tops(q_many.slice(0, 5))); // only 5 new: the other orders have run dry
  const q_s3 = R.takeNextRequest(q_tb);
  check('sorts: few new ones -> no more orders, each comment\'s own page', q_s3 && q_s3.kind === 'sub' && q_s3.id === 'id5' && q_tb.sorts.length === 0, JSON.stringify(q_s3));
  let q_asked = 1;
  while (R.takeNextRequest(q_tb)) q_asked++;
  check('sorts: then one page per still-hidden comment, none twice', q_asked === 195, String(q_asked));

  // replies hidden under a comment that hasn't been read on its own yet: that comment's page first
  const tdeep = R.newThread([F.initial[0], { data: { children: [{ kind: 't1', data: { id: 'k1', parent_id: 't3_x', author: 'u', body: 'b', depth: 0,
    replies: { kind: 'Listing', data: { children: [{ kind: 'more', data: { count: 2, parent_id: 't1_k1', depth: 1, children: ['k2', 'k3'] } }] } } } }] } }]);
  const d1 = R.takeNextRequest(tdeep);
  check('deep: the parent comment\'s own page', d1 && d1.kind === 'sub' && d1.id === 'k1' && !d1.one, JSON.stringify(d1));
  const d2 = R.takeNextRequest(tdeep);
  check('deep: still hidden after that -> each one\'s page', d2 && d2.id === 'k2' && R.takeNextRequest(tdeep)?.id === 'k3' && R.takeNextRequest(tdeep) === null, JSON.stringify(d2));

  R.numberTree(t);
  const nums = ['c1', 'c1a', 'c1a1', 'c1b', 'c2', 'c3', 'c3a', 'c4'].map((id) => `${id}=${t.index.get(id).num}`).join(' ');
  check('numbering', nums === 'c1=1 c1a=1.1 c1a1=1.1.1 c1b=1.2 c2=2 c3=3 c3a=3.1 c4=4', nums);

  // ---- pictures
  const pm = R.collectPostMedia(t.post);
  check('post pics: 2 gallery + 1 text link (failed one skipped)', pm.length === 3, JSON.stringify(pm.map((m) => m.url)));
  check('post pics: gallery original on i.redd.it', pm[0].url === 'https://i.redd.it/gal001.png' && pm[0].fallback.startsWith('https://preview.redd.it/gal001.png'));
  check('post pics: jpg gallery item', pm[1].url === 'https://i.redd.it/gal002.jpg');
  check('post pics: caption in label', /gallery picture 1 of 3 — caption: "Week P&L"/.test(pm[0].label), pm[0].label);
  check('post pics: preview link -> original', pm[2].url === 'https://i.redd.it/abc111.png' && pm[2].token === 'abc111', JSON.stringify(pm[2]));

  const cm = R.collectCommentMedia(t);
  check('comment pics: img777 once + imgur jpg (no gifv, no emote, no giphy)', cm.length === 2, JSON.stringify(cm.map((m) => m.url)));
  check('comment pics: owner + label', cm[0].owner === t.index.get('c1a') && cm[0].label === 'in comment [1.1] by u/trader1', cm[0].label);
  check('comment pics: imgur link', cm[1].url === 'https://i.imgur.com/XyZ.jpg');

  const single = R.collectPostMedia({ url: 'https://i.redd.it/one.jpeg', selftext: '' });
  check('single picture post', single.length === 1 && single[0].url === 'https://i.redd.it/one.jpeg');
  const vid = R.collectPostMedia({ is_video: true, url: 'https://v.redd.it/x', preview: { images: [{ source: { url: 'https://external-preview.redd.it/v.png?s=1' } }] } });
  check('video post: still frame', vid.length === 1 && /still frame/.test(vid[0].label));
  const xp = R.collectPostMedia({ url: 'https://www.reddit.com/r/a/comments/1/x', crosspost_parent_list: [{ url: 'https://i.redd.it/orig.png' }] });
  check('crosspost: picture from original', xp.length === 1 && xp[0].url === 'https://i.redd.it/orig.png' && /crossposted/.test(xp[0].label));
  const capped = R.collectPostMedia({ is_gallery: true, gallery_data: { items: Array.from({ length: 50 }, (_, i) => ({ media_id: `m${i}` })) },
    media_metadata: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`m${i}`, { status: 'valid', e: 'Image', m: 'image/jpg' }])) }, 40);
  check('post pics capped at 40', capped.length === 40);

  // pretend downloads: first post picture saved, second failed, third saved; comment pictures saved
  pm[0].result = { ok: true, file: 'images/post_01.png', from: pm[0].url };
  pm[1].result = { ok: false, error: 'HTTP 404' };
  pm[2].result = { ok: true, file: 'images/post_03.png', from: pm[2].url };
  cm[0].result = { ok: true, file: 'images/comment_01.png', from: cm[0].url };
  cm[1].result = { ok: true, file: 'images/comment_02.jpg', from: cm[1].url };

  rendered = R.renderThread(t, { version: '0.1.0', capturedAt: '2026-11-19 10:00 UTC', sourceUrl: 'https://www.reddit.com/r/Daytrading/comments/abc123/first_month/', focus: 'c3', mode: 'json', stopped: false, maxRequests: 40, postMedia: pm, commentMedia: cm });
  const has = (s) => rendered.includes(s);
  check('md: title', rendered.startsWith('# My first month of trading, AMA\n'));
  check('md: facts', has('- **Subreddit:** r/Daytrading') && has('- **Posted by:** u/trader1 (flair: Futures)') && has('- **Score:** 1,234 (87% upvoted)'));
  check('md: comment count', has("- **Comments:** 9 saved (Reddit's count: 12"), rendered.match(/Comments:\*\*.*/)?.[0]);
  check('md: no Links-to for a gallery', !has('Links to'));
  check('md: post link swapped for file', has('Here is my P&L [picture: images/post_03.png]'));
  check('md: post pictures list', has('1. images/post_01.png — gallery picture 1 of 3') && has('2. NOT SAVED (HTTP 404) — gallery picture 2 of 3'));
  check('md: OP tag + edited', has('[1.1] u/trader1 (OP) · 50 pts · 2025-11-18 21:10 UTC · edited'), rendered.match(/\[1\.1\].*/)?.[0]);
  check('md: indentation', has('\n  [1.1] u/trader1') && has('\n    [1.1.1] u/deep · 3 pts') && has('\n  line two'));
  check('md: comment picture swapped', has('  Here you go: [picture: images/comment_01.png]'));
  check('md: markdown link picture', has('see this chart [picture: images/comment_02.jpg] and https://i.imgur.com/XyZ.gifv'), rendered.match(/see .*/)?.[0]);
  check('md: mod comment tags + hidden score', has('[2] u/automod (MOD, pinned) · score hidden'));
  check('md: emote + gif placeholders', has('Reminder: no shilling [reaction gif] [emote]'));
  check('md: linked comment marked', has('[3] u/a3 (THE COMMENT THE LINK POINTED TO)'));
  check('md: negative score', has('[4] u/a4 · -3 pts'));
  check('md: not-saved section', has('## Not saved') && has('about 1 comment behind "load more" links') && has('[1.2] u/[deleted] · 1 pt ·'));
  check('md: not-saved says nothing about stopping when it didn\'t', !has('RedAnt stops after') && !has('refused'));
  const refusedMd = R.renderThread(t, { version: 'v', capturedAt: 'now', sourceUrl: 's', mode: 'json', stopped: 'refused', refusal: 'HTTP 403 — Reddit said: "Blocked"', maxRequests: 150 });
  check('md: refused says what Reddit said', refusedMd.includes('Reddit refused RedAnt\'s requests for more comments (HTTP 403 — Reddit said: "Blocked"), so RedAnt stopped asking.'), refusedMd.match(/Some replies.*/)?.[0]);
  const capMd = R.renderThread(t, { version: 'v', capturedAt: 'now', sourceUrl: 's', mode: 'json', stopped: 'cap', maxRequests: 150 });
  check('md: cap says the limit', capMd.includes('RedAnt stops after 150 extra requests per post'), capMd.match(/Some replies.*/)?.[0]);
  check('md: picture index', has('## Picture files') && has('- images/comment_02.jpg — in comment [3.1] by u/a3b — original: https://i.imgur.com/XyZ.jpg'));
  check('md: no junk values', !/undefined|NaN|\[object /.test(rendered), rendered.match(/.*(undefined|NaN|\[object ).*/)?.[0]);
  check('md: no triple blank lines', !/\n\n\n/.test(rendered));

  // ---- screen-read fallback
  const td = R.threadFromDom(clone(F.domRead));
  R.numberTree(td);
  check('dom: tree', td.roots.length === 2 && td.index.get('d1').children[0]?.id === 'd1a' && td.index.get('d1a').num === '1.1');
  check('dom: OP detected', td.index.get('d1a').isOp === true);
  const dpm = R.collectPostMedia(td.post);
  const dcm = R.collectCommentMedia(td);
  check('dom: pictures', dpm.length === 1 && dpm[0].url === 'https://i.redd.it/sss999.jpg' && dcm.length === 1 && dcm[0].url === 'https://i.redd.it/qqq111.png', JSON.stringify([dpm, dcm].map((l) => l.map((m) => m.url))));
  const dmd = R.renderThread(td, { version: '0.1.0', capturedAt: 'now', sourceUrl: 'u', mode: 'dom', postMedia: dpm, commentMedia: dcm });
  check('dom: md', dmd.includes('- **Score:** 1.2k') && dmd.includes('How saved') && dmd.includes('[1.1] u/op1 (OP) · 3 pts') && dmd.includes('[2] u/y\n'), dmd);
  check('dom: md clean', !/undefined|NaN|\[object /.test(dmd));

  // ---- clean source links
  check('clean: reddit share codes dropped', U.cleanUrl('https://www.reddit.com/r/Daytrading/comments/q1w2e3/first_month/?share_id=AbC123&utm_medium=ios_app&utm_term=1') ===
    'https://www.reddit.com/r/Daytrading/comments/q1w2e3/first_month/', U.cleanUrl('https://www.reddit.com/r/Daytrading/comments/q1w2e3/first_month/?share_id=AbC123&utm_medium=ios_app'));
  check('clean: x.com share codes dropped', U.cleanUrl('https://x.com/a/status/123?s=20&t=abc') === 'https://x.com/a/status/123');
  check('clean: other sites keep real params, lose trackers', U.cleanUrl('https://news.example.com/item?id=42&utm_source=tw&fbclid=x&page=2') ===
    'https://news.example.com/item?id=42&page=2', U.cleanUrl('https://news.example.com/item?id=42&utm_source=tw&fbclid=x&page=2'));
  check('clean: plain link unchanged', U.cleanUrl('https://example.com/a#b') === 'https://example.com/a#b');
  check('clean: junk in, junk out', U.cleanUrl('not a url') === 'not a url');
  check('rendered thread has no share code', !rendered.includes('share_id'));

  // ---- exact size line
  const sized = U.fillSizeLine(rendered, ' · plus 4 picture files in images/');
  const real = U.textStats(sized.md);
  check('size: placeholder replaced', !sized.md.includes(U.SIZE_MARK) && sized.md.split('\n')[2].startsWith('**Size of this file:** '), sized.md.split('\n')[2]);
  check('size: numbers describe the finished file exactly', JSON.stringify(sized.stats) === JSON.stringify(real) &&
    sized.md.includes(`${U.fmtInt(real.lines)} lines · ${U.fmtInt(real.words)} words · ${U.fmtInt(real.chars)} characters · plus 4 picture files`),
    JSON.stringify([sized.stats, real, sized.md.split('\n')[2]]));
  check('size: line count matches what an editor shows', real.lines === sized.md.split('\n').length - 1);
  const emoji = U.fillSizeLine(`# x\n\n${U.SIZE_MARK}\n\n🤦🏻‍♂️ hi\n`);
  check('size: emoji counted as characters, not code units', emoji.stats.chars === [...emoji.md].length && JSON.stringify(emoji.stats) === JSON.stringify(U.textStats(emoji.md)));
  // a file right at a digit boundary (e.g. 9,99x characters) still settles on exact numbers
  let edge = true;
  for (let n = 9940; n < 10010; n++) {
    const f = U.fillSizeLine(`# t\n\n${U.SIZE_MARK}\n\n${'a'.repeat(n)}\n`);
    if (JSON.stringify(f.stats) !== JSON.stringify(U.textStats(f.md))) { edge = false; break; }
  }
  check('size: exact across a digit boundary', edge);

  // ---- profiles
  const p1 = P.parseProfileUrl('https://www.reddit.com/user/example_trader/?share_id=x');
  check('profile url: overview by default', p1 && p1.name === 'example_trader' && p1.list === 'overview' && p1.sort === 'new' && p1.t === '', JSON.stringify(p1));
  check('profile url: /u/ + posts tab', P.parseProfileUrl('https://old.reddit.com/u/Bob_9/posts/')?.list === 'submitted');
  check('profile url: comments tab + top/year', (() => { const x = P.parseProfileUrl('https://www.reddit.com/user/bob/comments/?sort=top&t=year'); return x.list === 'comments' && x.sort === 'top' && x.t === 'year'; })());
  check('profile url: unknown tab -> overview, bad sort -> new', (() => { const x = P.parseProfileUrl('https://www.reddit.com/user/bob/weird?sort=evil'); return x.list === 'overview' && x.sort === 'new'; })());
  check('profile url: a post on a profile is a thread, not a profile', P.parseProfileUrl('https://www.reddit.com/user/bob/comments/abc/slug/') === null &&
    R.parseRedditUrl('https://www.reddit.com/user/bob/comments/abc/slug/')?.postId === 'abc');
  check('profile url: subreddit is not a profile', P.parseProfileUrl('https://www.reddit.com/r/Daytrading/') === null && P.parseProfileUrl('https://example.com/user/bob') === null);
  check('profile url: list address', P.listingUrl(p1, 't1_x') === 'https://www.reddit.com/user/example_trader/overview.json?limit=100&raw_json=1&sort=new&after=t1_x', P.listingUrl(p1, 't1_x'));

  const pr = P.newProfile(p1);
  P.ingestAbout(pr, clone(F.aboutReply));
  check('profile: page 1', P.ingestPage(pr, clone(F.profilePage1)) === 3 && pr.after === 't1_pc2');
  check('profile: page 2 skips the repeat', P.ingestPage(pr, clone(F.profilePage2)) === 1 && pr.after === null && pr.items.length === 4);
  threw = false;
  try { P.ingestPage(pr, { error: 403 }); } catch { threw = true; }
  check('profile: junk page raises an error', threw);
  const pmedia = P.collectProfileMedia(pr);
  check('profile pics: comment picture once + 2 gallery pictures', pmedia.length === 3 && pmedia[0].url === 'https://i.redd.it/zzz999.png' &&
    pmedia[1].url === 'https://i.redd.it/gg1.jpg' && pmedia[2].url === 'https://i.redd.it/gg2.jpg', JSON.stringify(pmedia.map((m) => m.url)));
  check('profile pics: labels', pmedia[0].label === 'in comment [1]' && pmedia[1].label.startsWith('in post [2] (gallery picture 1 of 2'), JSON.stringify(pmedia.map((m) => m.label)));
  pmedia[0].result = { ok: true, file: 'images/pic_01.png', from: pmedia[0].url };
  pmedia[1].result = { ok: true, file: 'images/pic_02.jpg', from: pmedia[1].url };
  pmedia[2].result = { ok: false, error: 'HTTP 404' };
  const pmd = P.renderProfile(pr, { version: '0.2.0', capturedAt: 'now', sourceUrl: U.cleanUrl('https://www.reddit.com/user/example_trader/?share_id=x'), stopped: false, maxPages: 10, media: pmedia });
  const phas = (s) => pmd.includes(s);
  check('profile md: title + size mark', pmd.startsWith(`# u/example_trader: Reddit profile\n\n${U.SIZE_MARK}\n`));
  check('profile md: account facts', phas('- **Account created:** 2015-12-13 09:46 UTC (') && phas('- **Karma:** 4,600 total (1,200 from posts, 3,400 from comments)') &&
    phas('- **Profile description:** Futures trader. NQ only.') && phas('- **Also:** verified'), pmd.slice(0, 900));
  check('profile md: saved count + date range', phas('- **Saved:** 4 items (2 posts, 2 comments), from 2025-11-19 08:13 UTC back to 2025-07-08'), pmd.match(/Saved:.*/)?.[0]);
  check('profile md: most active', phas('- **Most active in:** r/Daytrading (3), r/FuturesTrading (1)'), pmd.match(/Most active in:.*/)?.[0]);
  check('profile md: clean source', phas('- **Source:** https://www.reddit.com/user/example_trader/') && !phas('share_id'));
  check('profile md: comment entry', phas('### [1] COMMENT in r/Daytrading · 1 pt · ') && phas('On "My first month of trading" by u/example_trader (their own post) · https://www.reddit.com/r/Daytrading/comments/q1w2e3/first_month/pc1/') &&
    phas('Your proof is above [picture: images/pic_01.png]'), pmd);
  check('profile md: post entry', phas('### [2] POST in r/Daytrading · 333 pts · 477 comments · ') && phas('**My first month of trading**') &&
    phas('- Thread: https://www.reddit.com/r/Daytrading/comments/pp1/first_month/') && phas('- Flair: AMA') && phas('- Pictures: images/pic_02.jpg, NOT SAVED (HTTP 404)') && !phas('Links to: https://www.reddit.com/gallery'));
  check('profile md: negative score + edited', phas('### [3] COMMENT in r/FuturesTrading · -4 pts · 2025-11-16 13:33 UTC · edited'), pmd.match(/### \[3\].*/)?.[0]);
  check('profile md: oldest post kept, repeat not doubled', phas('### [4] POST in r/Daytrading · 12 pts · 1 comment') && !phas('dup'));
  check('profile md: picture index', phas('## Picture files') && phas('- images/pic_01.png — in comment [1] — original: https://i.redd.it/zzz999.png'));
  check('profile md: clean', !/undefined|NaN|\[object /.test(pmd) && !/\n\n\n/.test(pmd), pmd.match(/.*(undefined|NaN|\[object ).*/)?.[0]);
  const stoppedMd = P.renderProfile(P.newProfile(p1), { version: 'v', capturedAt: 'now', sourceUrl: 's', stopped: true, maxPages: 10, media: [] });
  check('profile md: empty + stopped note', stoppedMd.includes('_(nothing listed)_') && stoppedMd.includes('stopped after 10 pages') && stoppedMd.includes('- **Saved:** 0 items (0 posts, 0 comments)'), stoppedMd);

  // ---- profile note: say plainly when the list is complete
  check('profile note: list ended under the cap = everything', pmd.includes('- **Note:** This is everything Reddit lists for this account.'), pmd.match(/Note:.*/)?.[0]);
  const errMd = P.renderProfile(P.newProfile(p1), { version: 'v', capturedAt: 'now', sourceUrl: 's', stopped: true, stoppedNote: 'Reddit stopped answering after 3 pages, so older items are not included.', maxPages: 10, media: [] });
  check('profile note: Reddit stopped answering', errMd.includes('- **Note:** Reddit stopped answering after 3 pages'), errMd.match(/Note:.*/)?.[0]);
  const big = P.newProfile(p1);
  for (let i = 0; i < 1000; i++) big.items.push({ kind: 't1', d: { subreddit: 'x', body: 'b', created_utc: 1700000000 - i } });
  const bigMd = P.renderProfile(big, { version: 'v', capturedAt: 'now', sourceUrl: 's', stopped: false, maxPages: 10, media: [] });
  check('profile note: ended at ~1,000 = Reddit cap', bigMd.includes("- **Note:** Reddit stops listing at about 1,000 items, so anything older isn't included."), bigMd.match(/Note:.*/)?.[0]);
  big.after = 't1_more';
  const openMd = P.renderProfile(big, { version: 'v', capturedAt: 'now', sourceUrl: 's', stopped: false, maxPages: 10, media: [] });
  check('profile note: list not finished = may be missing', openMd.includes('older history may be missing'), openMd.match(/Note:.*/)?.[0]);

  // ---- pictures: no repeats, limit counts new files only
  const fetched = [];
  const written = [];
  const discarded = [];
  const bytesOf = { A: 'h1', B: 'h2', C: 'h2', D: 'h3', E: 'h4', F: 'h5' }; // C is B under a new address
  const picList = ['A', 'B', 'A', 'C', 'BAD', 'D', 'E', 'F'].map((u) => ({ url: `https://i.redd.it/${u}.jpg`, label: u }));
  const book = PIC.newPictureBook();
  const made = await PIC.savePictures(picList, {
    folder: 'RedAnt/x', prefix: 'pic', max: 3, book,
    fetchPic: async (m) => {
      const k = m.url.match(/\/(\w+)\.jpg/)[1];
      fetched.push(k);
      return k === 'BAD' ? { ok: false, error: 'HTTP 404' } : { ok: true, from: m.url, ext: 'jpg', hash: bytesOf[k] };
    },
    writePic: async (f, rel) => { written.push(rel); return { ok: true, file: `images/${rel.split('/').pop()}.${f.ext}` }; },
    discard: (f) => discarded.push(f.from),
  });
  const res = picList.map((m) => `${m.label}:${m.result.ok ? m.result.file + (m.result.duplicate ? '(dup)' : '') : m.result.error}`).join(' ');
  check('pictures: repeats reuse the first file, limit counts new files only', made === 3 && res ===
    'A:images/pic_01.jpg B:images/pic_02.jpg A:images/pic_01.jpg(dup) C:images/pic_02.jpg(dup) BAD:HTTP 404 D:images/pic_03.jpg E:over the picture limit F:over the picture limit', res);
  check('pictures: same address never fetched twice, same bytes never written twice', fetched.join() === 'A,B,C,BAD,D' &&
    written.join() === 'RedAnt/x/images/pic_01,RedAnt/x/images/pic_02,RedAnt/x/images/pic_03' && discarded.join() === 'https://i.redd.it/C.jpg', JSON.stringify([fetched, written, discarded]));
  check('pictures: counts', JSON.stringify(PIC.pictureCounts(picList)) === '{"files":3,"repeats":2,"failed":1,"skipped":2}', JSON.stringify(PIC.pictureCounts(picList)));
  check('pictures: repeat described', PIC.pictureWhere(picList[3]) === 'images/pic_02.jpg (same picture as an earlier one)' &&
    PIC.pictureWhere(picList[6]) === 'NOT SAVED (over the picture limit)');
  // a second list sharing the book (comments after the post): the post's picture is a repeat there too
  const second = [{ url: 'https://i.redd.it/A.jpg', label: 'again' }, { url: 'https://i.redd.it/Z.jpg', label: 'z' }];
  await PIC.savePictures(second, { folder: 'RedAnt/x', prefix: 'comment', max: 40, book,
    fetchPic: async (m) => ({ ok: true, from: m.url, ext: 'png', hash: 'hz' }), writePic: async (f, rel) => ({ ok: true, file: `images/${rel.split('/').pop()}.png` }) });
  check('pictures: shared book across lists + own numbering per prefix', second[0].result.duplicate && second[0].result.file === 'images/pic_01.jpg' &&
    second[1].result.file === 'images/comment_01.png', JSON.stringify(second.map((m) => m.result)));
  // a picture fetched without a fingerprint (direct download) is still saved
  const direct = [{ url: 'https://x.com/a.png' }];
  await PIC.savePictures(direct, { folder: 'f', prefix: 'img', max: 5, book: PIC.newPictureBook(),
    fetchPic: async (m) => ({ ok: true, from: m.url, direct: true, ext: 'png' }), writePic: async () => ({ ok: true, file: 'images/img_01.png' }) });
  check('pictures: no fingerprint still saved', direct[0].result.ok && direct[0].result.file === 'images/img_01.png');

  // ---- page markdown
  const page = { title: 'An Article', byline: 'Jane', siteName: 'Example', published: '', mode: 'reader', embeds: ['https://www.youtube.com/embed/x'],
    images: [{ url: 'https://e.com/a.png', alt: 'chart', result: { ok: true, file: 'images/img_01.png' } }, { url: 'https://e.com/b.png', alt: '', result: { ok: false, error: 'HTTP 403' } }] };
  const pageMd = renderPage(page, { body: 'Hello ![chart](images/img_01.png)', version: '0.1.0', capturedAt: 'now', url: 'https://e.com/p', tabTitle: 't' });
  check('page md', pageMd.includes('# An Article') && pageMd.includes('- **Author:** Jane') && pageMd.includes('reader view') &&
    pageMd.includes('- images/img_01.png — "chart" — original: https://e.com/a.png') && pageMd.includes('- NOT SAVED (HTTP 403) — original: https://e.com/b.png') &&
    pageMd.includes('## Embedded media (not saved)') && !pageMd.includes('Published'), pageMd);

  // ---- subreddits
  const s1 = S.parseSubredditUrl('https://www.reddit.com/r/ExampleSub/?share_id=x');
  check('sub url: front page', s1 && s1.name === 'ExampleSub' && s1.origin === 'https://www.reddit.com', JSON.stringify(s1));
  check('sub url: sort tabs', S.parseSubredditUrl('https://old.reddit.com/r/ExampleSub/new/')?.name === 'ExampleSub' &&
    S.parseSubredditUrl('https://www.reddit.com/r/ExampleSub/top/?t=week')?.name === 'ExampleSub');
  check('sub url: multireddit', S.parseSubredditUrl('https://www.reddit.com/r/subA+subB/')?.name === 'subA+subB');
  check('sub url: a post is a thread, not a subreddit', S.parseSubredditUrl('https://www.reddit.com/r/ExampleSub/comments/abc/x/') === null &&
    R.parseRedditUrl('https://www.reddit.com/r/ExampleSub/comments/abc/x/')?.postId === 'abc');
  check('sub url: not wiki, not a profile, not other sites', S.parseSubredditUrl('https://www.reddit.com/r/ExampleSub/wiki/index') === null &&
    S.parseSubredditUrl('https://www.reddit.com/user/bob/') === null && S.parseSubredditUrl('https://example.com/r/ExampleSub/') === null &&
    S.parseSubredditUrl('junk') === null);
  check('sub url: profile and thread parsers ignore it', P.parseProfileUrl('https://www.reddit.com/r/ExampleSub/') === null &&
    R.parseRedditUrl('https://www.reddit.com/r/ExampleSub/') === null);
  check('sub list address', S.listPath(s1, { sort: 'new' }, 't3_x') === '/r/ExampleSub/new.json?limit=100&raw_json=1&after=t3_x' &&
    S.listPath(s1, { sort: 'top', t: 'year' }) === '/r/ExampleSub/top.json?limit=100&raw_json=1&t=year', S.listPath(s1, { sort: 'top', t: 'year' }));
  check('sub summary from the page header', JSON.stringify(S.aboutFromPage({ title: 'Example Sub', description: ' Examples ', subscribers: '1,234' }, 'ExampleSub')) ===
    JSON.stringify({ title: 'Example Sub', public_description: 'Examples', subscribers: 1234 }) &&
    S.aboutFromPage({ title: 'r/examplesub', description: '', subscribers: '' }, 'ExampleSub') === null && S.aboutFromPage(null, 'x') === null &&
    S.aboutFromPage({ title: 'ExampleSub', subscribers: '0' }, 'ExampleSub')?.subscribers === 0);

  const nowMs = new Date(2026, 11, 3, 15, 0, 0).getTime();
  check('since: local start of day', S.sinceFromDate('2026-11-26', nowMs) === new Date(2026, 10, 26).getTime() / 1000);
  check('since: today is fine, tomorrow and junk are not', S.sinceFromDate('2026-12-03', nowMs) != null &&
    S.sinceFromDate('2026-12-04', nowMs) === null && S.sinceFromDate('2026-02-30', nowMs) === null && S.sinceFromDate('', nowMs) === null &&
    S.sinceFromDate('26/11/2026', nowMs) === null);

  const since = 1764000000;
  const post = (id, at, extra = {}) => ({ kind: 't3', data: { id, name: `t3_${id}`, title: `Post ${id}`, author: 'someone', score: 5,
    num_comments: 2, created_utc: at, permalink: `/r/ExampleSub/comments/${id}/x/`, ...extra } });
  const run = S.newRun(s1, since, '2025-11-24');
  const pg1 = { kind: 'Listing', data: { after: 't3_c', children: [
    post('old_pin', since - 99 * 86400, { stickied: true }), post('a', since + 5000), post('b', since + 4000), post('c', since + 3000)] } };
  const l1 = S.ingestListing(run, clone(pg1), 'new');
  check('listing: pinned old post neither kept nor counted as oldest', l1.added === 3 && l1.count === 4 && l1.oldest === since + 3000 && l1.after === 't3_c',
    JSON.stringify(l1));
  const pg2 = { kind: 'Listing', data: { after: 't3_e', children: [post('c', since + 3000), post('d', since + 10), post('e', since - 10)] } };
  const l2 = S.ingestListing(run, clone(pg2), 'new');
  check('listing: repeat skipped, older than the date dropped', l2.added === 1 && l2.oldest === since - 10 && run.posts.map((x) => x.d.id).join() === 'a,b,c,d',
    run.posts.map((x) => x.d.id).join());
  threw = false;
  try { S.ingestListing(run, { error: 404 }, 'new'); } catch { threw = true; }
  check('listing: junk reply raises an error', threw);
  S.ingestListing(run, { kind: 'Listing', data: { children: [post('t1', since + 3500)] } }, 'top-month');
  S.numberPosts(run);
  check('posts: newest first, numbered, file names', run.posts.map((x) => `${x.num}:${x.d.id}`).join() === '1:a,2:b,3:t1,4:c,5:d' &&
    run.posts[0].file === 'posts/001_Post-a.md' && run.width === 3, run.posts.map((x) => `${x.num}:${x.d.id}:${x.file}`).join());
  const wide = S.newRun(s1, 0, 'x');
  for (let i = 0; i < 1200; i++) wide.posts.push({ d: { id: `p${i}`, title: '', created_utc: 1000 + i } });
  S.numberPosts(wide);
  check('posts: 4-digit numbers past 999, id when no title', wide.width === 4 && wide.posts[0].file === 'posts/0001_p1199.md');

  const now = 1800000000;
  const day = 86400;
  check('top lists: newest list reached the date = none', S.topListsFor(now - 10 * day, now - 20 * day + 99999999, now).length === 0 &&
    S.topListsFor(null, now - day, now).length === 0);
  check('top lists: gap inside the past week = week only', S.topListsFor(now - 2 * day, now - 5 * day, now).join() === 'week');
  check('top lists: gap back 20 days = week + month', S.topListsFor(now - 3 * day, now - 20 * day, now).join() === 'week,month');
  check('top lists: newest list covers 10 days, date 200 days back = month + year', S.topListsFor(now - 10 * day, now - 200 * day, now).join() === 'month,year');
  check('top lists: date 3 years back = week..all', S.topListsFor(now - day, now - 1100 * day, now).join() === 'week,month,year,all');

  check('page time: Reddit page format', S.parseRedditTime('2026-11-18T14:03:00.123000+0000') === Date.UTC(2026, 10, 18, 14, 3, 0) / 1000 &&
    S.parseRedditTime('2026-11-18T15:00:00.000Z') === Date.UTC(2026, 10, 18, 15, 0, 0) / 1000 &&
    S.parseRedditTime('1763500000') === 1763500000 && S.parseRedditTime('1763500000000') === 1763500000 &&
    S.parseRedditTime('') === null && S.parseRedditTime('soon') === null, S.parseRedditTime('2026-11-18T14:03:00.123000+0000'));
  check('page address', S.feedStart(s1, { sort: 'new' }) === '/r/ExampleSub/new/' && S.feedStart(s1, { sort: 'top', t: 'month' }) === '/r/ExampleSub/top/?t=month');
  const fl = S.feedToListing([
    { id: 't3_AbC12', permalink: '/r/ExampleSub/comments/abc12/x/', title: 'T', author: 'a', subreddit: 'r/ExampleSub', score: '7', comments: '3',
      created: '2026-11-18T14:03:00.000000+0000', link: 'https://e.com', flair: 'Q', nsfw: true, pinned: false },
    { id: '', permalink: '/r/ExampleSub/comments/zz9/y/', title: 'U', score: '', comments: 'x', created: '' },
    { id: 'nonsense', permalink: '' },
  ]);
  const f0 = fl.data.children[0]?.data;
  check('page posts -> list data', fl.data.children.length === 2 && f0.id === 'abc12' && f0.name === 't3_abc12' && f0.score === 7 && f0.num_comments === 3 &&
    f0.created_utc === Date.UTC(2026, 10, 18, 14, 3, 0) / 1000 && f0.over_18 === true && f0.link_flair_text === 'Q' &&
    fl.data.children[1].data.id === 'zz9' && fl.data.children[1].data.score === null && fl.data.children[1].data.created_utc === null, JSON.stringify(fl));
  const pr2 = S.newRun(s1, 100, 'x');
  const lastRule = S.ingestListing(pr2, { data: { children: [post('old', 50), post('n1', 300), post('n2', 200)] } }, 'new', { oldestIsLast: true });
  check('page list: oldest = last post on the page (an unmarked pinned post at the top doesn\'t end the walk)', lastRule.oldest === 200 && lastRule.added === 2,
    JSON.stringify(lastRule));
  check('page list: a post without a time is left out', S.ingestListing(pr2, { data: { children: [post('nt', null)] } }, 'new').added === 0);
  check('duration', S.fmtDuration(20) === 'under a minute' && S.fmtDuration(25 * 60) === 'about 25 min' && S.fmtDuration(100 * 60) === 'about 1 h 40 min');
  check('top list names', S.topName('all') === 'all time' && S.topName('week') === 'the past week');
  check('via label', S.viaLabel('new') === '' && S.viaLabel('top-year') === "found in Reddit's top posts of the past year");

  run.about = { title: 'Example Sub', public_description: 'A place\nfor examples', subscribers: 12345, created_utc: 1500000000, over18: false };
  run.newEnd = 'date';
  run.posts[0].result = { ok: true, comments: 12, pictures: 2, partial: false };
  run.posts[1].result = { ok: true, comments: 0, pictures: 0, partial: true };
  run.posts[2].result = { ok: true, comments: 3, pictures: 0, partial: false };
  run.posts[3].result = { ok: false, error: 'HTTP 500' };
  run.posts[1].d.link_flair_text = 'Question';
  const idx = S.renderIndex(run, { version: '0.3.0', capturedAt: 'now', sourceUrl: 'https://www.reddit.com/r/ExampleSub/', pictureFiles: 2,
    totals: { lines: 1234, words: 56789, chars: 300000 } });
  const ihas = (x) => idx.includes(x);
  check('index: title + size mark', idx.startsWith(`# r/ExampleSub: subreddit snapshot\n\n${U.SIZE_MARK}\n`));
  check('index: subreddit facts', ihas('- **Subreddit:** r/ExampleSub — Example Sub') && ihas('- **About:** A place for examples') &&
    ihas('- **Members:** 12,345') && ihas('- **Created:** 2017-07-14') && !ihas('**Flags:**'), idx.slice(0, 900));
  check('index: asked for + found + saved', ihas('- **Asked for:** every post from 2025-11-24 (the start of that day, local time)') &&
    ihas("- **Found:** 5 posts (1 of them only through Reddit's top-post lists)") &&
    ihas('- **Saved:** 3 posts with 15 comments and 2 picture files, from ') && ihas('- **Not saved:** 2 posts, marked NOT SAVED below'), idx.slice(0, 1400));
  check('index: total size of the post files', ihas('- **All post files together:** 1,234 lines · 56,789 words · 300,000 characters'));
  check('index: complete note', ihas('- **Note:** This is every post Reddit lists from 2025-11-24 on.'), idx.match(/Note:.*/)?.[0]);
  check('index: saved post line', ihas('- **[1]** Post a · ') && ihas('u/someone · 5 pts · 12 comments saved · 2 pictures → posts/001_Post-a.md'), idx);
  check('index: partial + flair', ihas('0 comments saved (not all could be loaded) · flair: Question → posts/002_Post-b.md'), idx);
  check('index: top-list post marked', ihas("found in Reddit's top posts of the past month → posts/003_Post-t1.md"), idx);
  check('index: failed post', ihas('2 comments on Reddit → NOT SAVED (HTTP 500) · https://www.reddit.com/r/ExampleSub/comments/c/x/'), idx);
  check('index: never reached post', ihas('→ NOT SAVED (RedAnt stopped before this post) · https://www.reddit.com/r/ExampleSub/comments/d/x/'), idx);
  check('index: clean', !/undefined|NaN|\[object /.test(idx) && !/\n\n\n/.test(idx), idx.match(/.*(undefined|NaN|\[object ).*/)?.[0]);

  run.newEnd = 'cap';
  run.newOldest = since + 3000;
  run.topLists = ['week', 'month'];
  run.stopNote = 'You stopped RedAnt after 3 of 5 posts.';
  const capIdx = S.renderIndex(run, { version: 'v', capturedAt: 'now', sourceUrl: 's', pictureFiles: 0, totals: null });
  check('index: cap note names the lists and the reach', capIdx.includes("Reddit only lists a subreddit's newest ~1,000 posts, and here they reach back only to " +
    U.fromEpoch(since + 3000)) && capIdx.includes("top-post lists (the past week, the past month)") && capIdx.includes('less popular posts from before'),
    capIdx.match(/Note:.*/)?.[0]);
  check('index: stop note', capIdx.includes('- **Stopped:** You stopped RedAnt after 3 of 5 posts.'));
  check("index: no cut-short line when Reddit didn't refuse", !capIdx.includes('Comments cut short'));
  run.moreRefused = { text: 'HTTP 403 — Reddit said: "Blocked"', at: 2 };
  const refIdx = S.renderIndex(run, { version: 'v', capturedAt: 'now', sourceUrl: 's', pictureFiles: 0 });
  check('index: says from which post big threads were cut short', refIdx.includes('- **Comments cut short:** Reddit refused RedAnt\'s requests for more comments at post [2] (HTTP 403 — Reddit said: "Blocked"), so RedAnt stopped asking.'),
    refIdx.match(/Comments cut short.*/)?.[0]);
  run.moreRefused = {};
  run.newEnd = 'all';
  run.listed = 5;
  const pageAll = S.renderIndex(run, { version: 'v', capturedAt: 'now', sourceUrl: 's' });
  check('index: list ran out (from the page) = careful note, no "how read" line', pageAll.includes("Reddit's page for this subreddit stopped offering more posts after 5 (back to ") &&
    pageAll.includes('That usually means there are no older posts.') && !pageAll.includes('How the list was read'), pageAll.match(/Note:.*/)?.[0]);
  run.mode = 'data';
  const dataAll = S.renderIndex(run, { version: 'v', capturedAt: 'now', sourceUrl: 's' });
  check('index: list ran out (data backup) = whole subreddit + how read', dataAll.includes("Reddit's list for this subreddit ends before 2025-11-24, so this is every post it lists.") &&
    dataAll.includes("- **How the list was read:** as data from Reddit, because RedAnt couldn't read the subreddit's own page"), dataAll.slice(0, 1500));
  run.mode = 'page';
  const empty = S.newRun(s1, since, '2025-11-24');
  empty.newEnd = 'date';
  const emptyIdx = S.renderIndex(empty, { version: 'v', capturedAt: 'now', sourceUrl: 's' });
  check('index: no posts', emptyIdx.includes('_(no posts from 2025-11-24 on)_') && emptyIdx.includes('- **Saved:** 0 posts with 0 comments and 0 picture files') &&
    !/undefined|NaN/.test(emptyIdx), emptyIdx);

  // a thread saved as part of a subreddit: pictures one level up, and where it belongs
  const tp = R.newThread(clone(F.initial));
  R.numberTree(tp);
  const partMd = R.renderThread(tp, { version: 'v', capturedAt: 'now', sourceUrl: 's', mode: 'json', postMedia: [], commentMedia: [],
    imagesNote: 'Picture files are in the images folder one level up from this file.', partOf: 'post [4] of 9 in a snapshot of r/ExampleSub' });
  check('thread in a subreddit: images note + part of', partMd.includes('Picture files are in the images folder one level up from this file.') &&
    !partMd.includes('next to this file') && partMd.includes('- **Part of:** post [4] of 9 in a snapshot of r/ExampleSub\n- **Source:** s'), partMd.slice(0, 1200));
  check('thread on its own: unchanged wording, no part-of line', rendered.includes('Picture files are in the images folder next to this file.') && !rendered.includes('Part of'));
} catch (e) {
  fail++;
  lines.push(`CRASH ${e && e.stack ? e.stack : e}`);
}

lines.push(`SUMMARY pass=${pass} fail=${fail}`);
document.getElementById('results').textContent = lines.join('\n');
document.getElementById('sample').textContent = rendered;
