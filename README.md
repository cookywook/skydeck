# skydeck

A small multi-column Bluesky client: Home, Notifications, feeds and saved searches side by side.

It exists because a deck-style client should never go quietly stale. Every column shows when it last
updated, and a login that can no longer be renewed produces a sign-in prompt rather than old posts.
[The bug report that started it](docs/deck-blue-bug-report.md) describes the failure it is built to avoid.

## Use it

Open <https://cookywook.github.io/skydeck/> and sign in with your handle and an
[app password](https://bsky.app/settings/app-passwords). In Chrome, use *Cast, save and share → Install page
as app* to give it its own window.

Sign in separately on each device. Each one then holds its own login, so they cannot invalidate each other.

- **＋** adds a search or feed column (paste a `bsky.app/profile/…/feed/…` link).
- **⤓ / ⤒** export and import your columns as a JSON file, to copy them to another device.
- Like, repost and reply from any post; **✎** writes a new post (⌘/Ctrl + Enter sends).
- Attach up to four images to a post or reply with **🖼 Image**, or paste or drop them into the composer.
  They are resized and re-encoded before upload, which also strips location data from photos.
- **✨** beside an image's alt text asks Claude to write it. This uses your own
  [Anthropic API key](https://console.anthropic.com/settings/keys), kept in local storage until you sign out and billed to you;
  the image goes straight from your browser to Anthropic.

## What is stored

Everything stays in your browser's local storage: the login tokens Bluesky returns and your column list.
The app password is sent only to Bluesky and is not kept. There is no skydeck server; the page is static
files and talks directly to Bluesky.

## Accounts on a self-hosted server

The copy at cookywook.github.io signs in only to accounts hosted by Bluesky. Its security policy names
the servers the page may talk to, and that list is fixed when the page is built, so it cannot reach a
server you run yourself.

To use an account on your own server (PDS), build a copy for it with `SKYDECK_SERVICE` set to the
server's address:

```bash
SKYDECK_SERVICE=https://pds.example.com npm run build
```

The same setting can go in a `.env.local` file. To host that copy on GitHub Pages, fork this repository,
add a repository variable named `SKYDECK_SERVICE` (*Settings → Secrets and variables → Actions →
Variables*), and enable Pages with GitHub Actions as the source. The sign-in dialog then names the server.

## Not yet

Posting video, full thread view, multiple accounts, moderation settings, lists and DMs.

## Develop

```bash
npm install
npm run dev     # http://localhost:5199
npm test
npm run build
```

- `src/lib/session.ts` owns the login, including recovery when a refresh token is rejected.
- `src/lib/poller.ts` is the polling loop and the wake-from-sleep detection.
- `src/lib/columns.ts` fetches and shapes each kind of column.

Pushing to `main` runs the tests and deploys to GitHub Pages.
