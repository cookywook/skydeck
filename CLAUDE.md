# skydeck: notes for agents

A static, multi-column Bluesky client (React + Vite + TypeScript), deployed to GitHub Pages from `main`.
There is no server: the page talks only to Bluesky (or the `SKYDECK_SERVICE` PDS) and to Anthropic for alt text.
The README describes the features and the main files; read it first.

## What matters most

- A column must never go quietly stale. Changes to `session.ts` or `poller.ts` keep the guarantees the
  browser tests check: a login that cannot be renewed shows a sign-in prompt, two windows sharing one login
  must not sign each other out, and a column says when it last updated.
- The Content-Security-Policy in `vite.config.ts` lists every host the page may contact. Adding a host is a
  deliberate change: say why in the PR.
- The app password is never stored. The Anthropic key is the user's own, kept in local storage and cleared on
  sign-out. Alt text uses `claude-haiku-5-5` to keep that key's bill small.

## Before opening a PR

```bash
npm test            # unit tests (vitest)
npm run build       # also type-checks
npm run e2e         # browser tests against e2e/fake-bluesky.ts
```

A bug fix gets a test that would have caught it, in `src/lib/*.test.ts` or `e2e/deck.e2e.ts`. When a change
needs Bluesky behaviour the fake in `e2e/fake-bluesky.ts` lacks, add it there.

## Conventions

- UK English, plain words, in UI text, comments, commit messages and PR descriptions.
- Commit and PR titles say what changes for the person using the app ("Show the repost menu again"), not the
  code. PRs are squash-merged as "<summary> (#N)", with a body that explains the cause and the fix.
- Comments explain why, not what.
- Keep the README's feature list and "Not yet" section true when a feature lands.
