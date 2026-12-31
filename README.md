# skydeck

A small multi-column Bluesky client: Home, Notifications, feeds, lists and saved searches side by side.

It exists because a deck-style client should never go quietly stale. Every column shows when it last
updated, and a login that can no longer be renewed produces a sign-in prompt rather than old posts.
[The bug report that started it](docs/deck-blue-bug-report.md) describes the failure it is built to avoid.

## Use it

Open <https://cookywook.github.io/skydeck/> and sign in with your handle and an
[app password](https://bsky.app/settings/app-passwords). In Chrome, use *Cast, save and share → Install page
as app* to give it its own window.

Sign in separately on each device. Each one then holds its own login, so they cannot invalidate each other.

- **✎** writes a new post (⌘/Ctrl + Enter sends) and **＋** adds a search, feed or list column
  (paste a `bsky.app/profile/…/feed/…` link for a feed).
- **Lists** follow a chosen group of people in a column of their own, replies included. Pick one of your own lists,
  or paste a `bsky.app/profile/…/lists/…` link to follow someone else's. Make and edit lists in Bluesky.
- Sign in to several Bluesky accounts at once with **Add another account…** in Settings. Each column belongs to one
  account, named in its header, where you can move it to another. Likes, replies, follows, mutes and moderation
  settings in a column are that account's; the composer says which account it posts as and lets you change it.
- **⚙** opens Settings, which holds everything else in one place, each option saying what is set now: the notification
  sound and desktop alerts, languages, spoiler shields, your Anthropic key, copying your setup to another
  device, and signing out.
- **Languages** chooses which languages feed and search columns show. A post that does not say its language
  is judged by its text, in the browser, and kept when that is too short to tell. Home, lists and
  Notifications always show everything.
- **Spoilers** hides spoilers for a topic, such as a film that has just come out, for a few days up to three months.
  Give the topic and any other words that give it away. Posts that mention them, in their text, image
  descriptions, link previews or a quoted post, are folded with the topic named, in every column and thread,
  and desktop alerts leave their text out. **Show** opens one on purpose. The shield ends by itself.
- **Copy to another device** exports and imports your columns, languages and spoiler shields as a JSON file.
- Like, repost and reply from any post.
- Notifications say which post they are about: its words or, when it has none, its picture, video, GIF or link card.
- GIFs play in the post, without sound, while they are on screen. Click one to pause it. If your device is set to reduce
  motion, they wait for a click.
- Click a post to read the whole conversation. Long branches fold, and **Show more** opens them.
- **⋯** on one of your own posts deletes it, after asking. This works from any column, for every account you are signed in to.
- **⋯** on anyone else's post mutes or blocks its author, or reports the post to Bluesky's moderators.
- Mute or block from someone's profile. Your moderation settings from Bluesky (content labels,
  labelers you subscribe to, muted words and hidden posts) apply here too: what Bluesky would hide
  is left out of columns, and folded with the reason in a thread or profile you opened.
- Attach up to four images to a post or reply with **🖼 Image or video**, or paste or drop them into the composer.
  They are resized and re-encoded before upload, which also strips location data from photos.
- Attach one video instead (MP4, MOV, WebM or MPEG, up to 10 minutes and 300 MB) the same way. It uploads and is
  processed by Bluesky while you write. Press **Post** without waiting if you like: the post moves to the corner of
  the deck, shows how the video is getting on, and goes out when it is ready, as long as the page stays open. Unlike images, the file is sent as it is,
  including any location your camera saved in it. Bluesky takes videos only from accounts
  with a confirmed email address, and limits how many you can upload in a day.
- **✨** beside an image's alt text asks Claude to write it. This uses your own
  [Anthropic API key](https://console.anthropic.com/settings/keys), kept in local storage until you sign out of your last account and billed to you;
  the image goes straight from your browser to Anthropic.

## What is stored

Everything stays in your browser's local storage: the login tokens Bluesky returns for each account, your column list, your chosen languages and your spoiler shields.
The app password is sent only to Bluesky and is not kept. There is no skydeck server; the page is static
files and talks directly to Bluesky.

## Accounts on a self-hosted server

The copy at cookywook.github.io signs in only to accounts hosted by Bluesky. Its security policy names
the servers the page may talk to, and that list is fixed when the page is built, so it cannot reach a
server you run yourself.

To use an account on your own server (PDS), build a copy for it with `SKYDECK_SERVICE` set to the
server's address (every account in that copy then has to be on that server):

```bash
SKYDECK_SERVICE=https://pds.example.com npm run build
```

The same setting can go in a `.env.local` file. To host that copy on GitHub Pages, fork this repository,
add a repository variable named `SKYDECK_SERVICE` (*Settings → Secrets and variables → Actions →
Variables*), and enable Pages with GitHub Actions as the source. The sign-in dialog then names the server.

## Not yet

Captions on videos you post, changing moderation settings (do that in Bluesky) and DMs.

## Develop

```bash
npm install
npm run dev     # http://localhost:5199
npm test        # unit tests
npm run e2e     # browser tests of the built app against a fake Bluesky
npm run build
```

- `src/lib/accounts.ts` keeps the list of signed-in accounts and says which one each column belongs to.
- `src/lib/session.ts` owns one account's login, including recovery when a refresh token is rejected.
- `src/lib/poller.ts` is the polling loop and the wake-from-sleep detection.
- `src/lib/fetchTimeout.ts` puts a time limit on every request to Bluesky, so one stuck request cannot hold up the rest.
- `src/lib/columns.ts` fetches and shapes each kind of column.
- `src/lib/moderation.ts` applies your Bluesky moderation settings to posts.
- `src/lib/spoilers.ts` decides which posts a spoiler shield folds.
- `src/lib/gifs.ts` recognises GIFs from Bluesky's picker and finds the video to play for each.
- `src/lib/video.ts` uploads a video to Bluesky's video service and waits for it to be processed.
- `e2e/fake-bluesky.ts` stands in for Bluesky in the browser tests, with single-use refresh tokens
  a switchable network and requests that never get an answer, so the tests can check that a column never goes quietly stale.

Pushing to `main` runs the tests and deploys to GitHub Pages.
