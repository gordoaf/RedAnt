# Changelog

## 0.3.1

- Comments hidden behind "load more" links are loaded again. Reddit now refuses the request RedAnt
  used for them, so big threads stopped at the first ~500 comments. RedAnt now asks the same way it
  asks for the thread itself: the thread in a few other sort orders, then each still-missing
  comment's own page. Up to 150 extra requests per post (each one is still spaced out).
- If Reddit refuses a request for more comments anyway, RedAnt stops asking for the rest of that run
  instead of collecting refusals, and `index.md` and each post file say so.

## 0.3.0

- Whole subreddits: click RedAnt on `reddit.com/r/NAME`, pick a date, and it saves every post from
  that date on, each with all its comments and pictures, plus `index.md`, a list of the posts to
  start from. Reddit only lists a subreddit's newest ~1,000 posts; when those don't reach the date,
  RedAnt adds older posts from Reddit's top-post lists and `index.md` says exactly what may be missing.
  The list of posts is read from the subreddit's own pages, the way they load as you scroll.
- A Stop button for subreddit runs keeps everything saved so far.
- While RedAnt works, it keeps the computer and its screen from going to sleep (new permission: power).
- Waits when Reddit asks it to slow down, and paces itself by the request allowance Reddit reports.
- If Chrome stops RedAnt partway (a browser or extension restart), the popup now says so instead of
  showing the job as still running.

## 0.2.1

- A picture that appears more than once (the same address, or the same image under a new address,
  as when a post is shared to several subreddits) is saved once. Every mention points to that file,
  and repeats don't count toward the picture limit.
- Profile snapshots say plainly when they hold everything Reddit lists for the account.
- Small icons are judged by a picture's real or declared size, so a picture that hasn't finished
  loading is no longer mistaken for one.

## 0.2.0

- Reddit profiles: click RedAnt on `reddit.com/user/NAME` to save the account's posts and comments,
  newest first, with pictures.
- The top of every `snapshot.md` gives its exact size (lines, words, characters).
- Share codes and ad trackers are removed from saved links.

## 0.1.0

- First version: Reddit threads (all comments and pictures), any web page (main text and pictures)
  and PDFs, saved to a folder in Downloads with the file path copied.
