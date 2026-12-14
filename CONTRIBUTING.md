# Contributing to jvinu

Thanks for helping. A few things to know before you open a pull request.

## The licence, the CLA and the name

- jvinu is under the [AGPL-3.0](LICENSE). Your contribution ships under it too.
- Before your first pull request is merged, you sign the [Contributor License Agreement](CLA.md)
  by replying to the bot's comment on it. You keep your copyright; the agreement lets the
  project also offer jvinu under other terms (such as a commercial licence), while every open
  version stays AGPL.
- The jvinu name and logo aren't part of the code licence: see [TRADEMARKS.md](TRADEMARKS.md).

## Reporting security problems

Not in a public issue: see [SECURITY.md](SECURITY.md).

## Working on the code

```bash
npm install
npm run dev          # http://localhost:3000
npx tsc --noEmit     # types
npm run lint
npx vitest run       # tests; a driver's tests run against an in-memory stand-in for its service
```

- Fix bugs test-first where you can: a test that fails without the fix.
- Keep a pull request to one change, and say in it why the change is needed.
- Write commit messages that say what changed and why, in plain words.
