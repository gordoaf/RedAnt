<p align="center"><img src="docs/logo.png" width="128" alt="RedAnt logo"></p>

# RedAnt

RedAnt is a Chrome extension that saves a web page as a clean text file, with its pictures, so you
can hand it to an AI chat or keep it. It can also save a whole subreddit, back to a date you pick.

One click saves the page into a folder in your Downloads and copies the file's path. Paste that path
into an AI that can read files on your computer, or drag the file and its pictures into a chat. No
more copying text and screenshotting pictures one by one.

It is built for Reddit, which many AI tools can't open:

- **a Reddit thread:** the post, every comment it can load (with authors, scores and times, threaded
  so replies stay under the comment they answer), and the pictures in the post and the comments;
- **a Reddit profile:** the account's age and karma, then its posts and comments, newest first, with
  pictures;
- **a whole subreddit:** every post back to a date you pick, each with all its comments and pictures,
  and a list of the posts to start from;
- **any other page:** the main text, the way Chrome's reader view shows it (menus and ads removed),
  and its pictures;
- **a PDF:** the file itself.

> [!WARNING]
> **Use it at your own risk.** Reddit's [User Agreement](https://www.redditinc.com/policies/user-agreement)
> limits automated access to the site. RedAnt only reads what you are already looking at, from your
> own browser, and it paces its requests like a person browsing. But nobody can promise Reddit will
> never object. Treat other people's posts with care.
>
> RedAnt is an independent project. It is not affiliated with or endorsed by Reddit.

## Install (about a minute)

Chrome only installs extensions from its Web Store with one click. RedAnt isn't there, so it's
installed by hand:

1. Download **RedAnt-v…zip** from the [latest release](https://github.com/gordoaf/RedAnt/releases/latest)
   and unzip it somewhere it can stay, for example `Documents\RedAnt`. Chrome runs it from that
   folder, so don't delete it.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped **RedAnt** folder (the one with `manifest.json` in it).
5. Optional: click the puzzle-piece icon on the toolbar and pin RedAnt.

**To update:** unzip the new version over the old folder, then click the reload arrow on RedAnt's
card in `chrome://extensions`.

It needs Chrome 116 or newer. Other Chromium browsers (Edge, Brave) should work the same way but
haven't been tested.

## Use

Click the RedAnt icon, or press **Alt+Shift+S**. You can change the key at
`chrome://extensions/shortcuts`. The snapshot starts by itself and the popup shows progress. Closing
the popup doesn't stop it. When it finishes, the path is on your clipboard, for example:

    C:\Users\you\Downloads\RedAnt\2026-11-19_103012_reddit_AskHistorians_Why-did-Rome-fall\snapshot.md

For a profile, open `reddit.com/user/NAME` and click RedAnt the same way. It follows the tab you're
on: **Posts**, **Comments**, or **Overview** for both.

### A whole subreddit

Open `reddit.com/r/NAME` and click RedAnt. Pick how far back to go (a date, or 1 day, 1 week, 1 month
or 1 year) and click **Start**. RedAnt lists the posts from that date on, then saves each one with all
its comments and pictures. The popup shows how many posts are done and roughly how long is left. (On a subreddit, the
keyboard shortcut opens the popup so you can pick the date.)

- A big run can take an hour or more, because RedAnt goes at a polite pace and waits whenever Reddit
  asks it to. Keep the tab open on Reddit until it finishes. Other tabs are fine, and closing the popup
  doesn't stop it. RedAnt keeps the computer and its screen from going to sleep until it's done.
- **Stop** ends the run early and keeps everything saved so far.
- The path copied at the end is `index.md`: what you asked for, what was saved, and one line per post
  pointing to its file.

Each snapshot folder holds:

| File | What it is |
| --- | --- |
| `snapshot.md` | The file to hand over. Plain text. The top gives its exact size (lines, words, characters), so whoever reads it knows what's coming. Thread comments are numbered by position: [2.1] is the first reply to comment [2]. |
| `images/` | The pictures. Each one is named in `snapshot.md` where it appeared. A picture posted more than once (the same address, or the same image under a new address) is saved once, and every mention points to that file. |
| `raw.json` | Reddit only: everything Reddit sent, untouched, in case you ever need it. |

A subreddit folder holds `index.md` (the file to hand over), a `posts` folder with one file per post
(each laid out like `snapshot.md`) and the shared `images` folder. It has no `raw.json`, which would be
very large. While a subreddit run is going, Chrome's download bubble stays hidden and the saved files
are kept out of Chrome's download list; only `index.md` is listed there.

## Privacy

Everything stays on your computer. RedAnt has no server and no analytics, and it never sends what it
saves anywhere. It reads the page from your own browser, so it sees what you see when you're logged
in. Share codes and ad trackers (`share_id`, `utm_…`, `fbclid` and the like) are removed from links
before they're written into a snapshot.

**Why it asks for access to all websites:** so one click works on any page you choose, and so it can
fetch a page's pictures from wherever they're hosted. It only acts when you click it or press the
shortcut.

## How it reads Reddit

It asks Reddit for the thread's data from inside your own tab, the same way the page itself does.
Then it fetches the comments hidden behind "load more" links: the thread again in a few other sort
orders, then each still-missing comment's own page, up to 150 extra requests, 1.2 seconds apart. If
Reddit refuses one of those, RedAnt stops asking for the rest of the run and the files say so. If
Reddit refuses the thread's data, it falls back to saving the comments showing on screen, and the
file says so. Profiles are read 100 items at a time, up to Reddit's own limit of about 1,000.

For a subreddit, it reads the list of posts from the subreddit's own pages, the same pieces the page
loads as you scroll (about 25 posts each, 1.2 seconds apart). Then it reads each post and its
comments the same way as a single thread.

## Limits

- **Very big threads:** anything past 150 extra requests is skipped, and the file says how much was
  left out. A thread with a few thousand comments can take a few minutes.
- **Pictures:** up to 40 new pictures for a post, 40 for its comments, 40 for a profile and 60 for
  any other page. The rest are listed with their addresses.
- **Videos** aren't saved. You get a still frame and the link.
- **Other sites:** only what has loaded. On endless-scroll pages, scroll down first.
- **Profiles:** posts and comments that were deleted or removed don't appear, because Reddit doesn't
  list them.
- **Subreddits:** Reddit only lists a subreddit's newest ~1,000 posts. On a quiet subreddit that can
  go back years; on a busy one, only days. When it doesn't reach your date, RedAnt adds older posts
  from Reddit's top-post lists, which only hold the most upvoted ones. `index.md` says how far the full
  list reached and what may be missing. Deleted and removed posts aren't listed either.
- Chrome doesn't let extensions run on its own pages (`chrome://`, the Web Store).

## For developers

Plain JavaScript (Manifest V3), with no build step. The files in this repository are the extension.

- `background.js` runs each snapshot. `lib/reddit.js`, `lib/profile.js`, `lib/subreddit.js` and
  `lib/page.js` turn what was read into the saved files. `lib/inject.js` runs inside the page. `lib/pictures.js` saves pictures
  without repeats.
- Tests: `python tests/run_tests.py` runs them all in headless Chrome, with a throwaway profile and
  the network blocked. `tests/flow.html` runs whole snapshots against a pretend Reddit.
- Icons: `python tools/make_icons.py` redraws them (needs Pillow).

Third-party code in `vendor/` is unchanged from npm (see `vendor/VERSIONS.txt`): Mozilla Readability
(Apache-2.0), Turndown and turndown-plugin-gfm (MIT).

## Questions people ask

**How do I save a Reddit thread with all its comments?**
Open the thread and click RedAnt (or press Alt+Shift+S). It saves the post and
every comment it can load, threaded, with authors, scores and pictures, into
one `snapshot.md` file.

**How do I give a Reddit thread to ChatGPT or another AI?**
Many AI tools can't open Reddit. Save the thread with RedAnt, then drag
`snapshot.md` and its pictures into the chat, or paste the file's path into an
AI that can read files on your computer.

**Can it export a Reddit user's posts and comments?**
Yes. Open `reddit.com/user/NAME` and click RedAnt. You get the account's age
and karma, then its posts and comments, newest first, up to Reddit's limit of
about 1,000.

**Can it download every post and comment in a subreddit?**
Yes, back to a date you pick. Open `reddit.com/r/NAME`, click RedAnt, choose
the date and click Start. Each post is saved with all its comments and
pictures, and `index.md` lists them all. Reddit only lists a subreddit's
newest ~1,000 posts, so on a very busy subreddit some older, less upvoted
posts can be missing; `index.md` says so when that happens.

**Does it work on other websites?**
Yes. Any page is saved as clean Markdown text, the way Chrome's reader view
shows it, with its pictures. A PDF is saved as the file itself.

**Is it on the Chrome Web Store?**
No. It is installed by hand with **Load unpacked**; the
[steps](#install-about-a-minute) take about a minute.

**Is it free? Does it send my data anywhere?**
It is free and open source (MIT). Everything stays on your computer: no
server, no analytics.

## More ants

Small, free tools that save things from the web to your own PC:

- **[DiscordAnt](https://github.com/gordoaf/DiscordAnt)**: Discord channel
  history, or one person's messages across a server, with pictures. Windows.
- **[X-Ant](https://github.com/gordoaf/X-Ant)**: an X (Twitter) account's
  posts and pictures, back to its first post, without the X API. Windows.

## License

[MIT](LICENSE)
