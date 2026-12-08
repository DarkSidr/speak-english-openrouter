# Contributing and release flow

## Branches

| Branch | Purpose |
| --- | --- |
| `main` | Stable, released code. Every commit here should be releasable. |
| `dev` | Integration branch. All changes land here first. |
| `feat/...`, `fix/...`, `docs/...` | Short-lived branches cut from `dev` for one change. |

Workflow:

1. `git switch dev && git pull` — start from the latest `dev`.
2. `git switch -c feat/short-name` — one change per branch.
3. Commit, push the branch and open a pull request **into `dev`**.
   CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm test`, `npm run check`
   and `npm run build` on the pull request.
4. After review and green CI, squash-merge into `dev`.
5. When `dev` is worth releasing, merge it into `main` (`git switch main && git pull && git merge --no-ff dev`).
6. Cut the release from `main` (see below). The release workflow bumps the
   version, tags the commit and attaches the ZIP + checksum to a GitHub Release.

Direct pushes to `main` are meant for release commits only. Enable branch
protection in **Settings → Branches** if you want that enforced by GitHub.

## Release

Two equivalent ways, both implemented in `.github/workflows/release.yml`:

**A. From the Actions tab (no local git needed).**
`Actions → Release → Run workflow`, choose the branch `main` and then:

- `bump = none`, `tag = v0.4.0` — publish an existing tag (useful for the first
  release, or to re-attach the ZIP to a tag that has no GitHub Release yet);
- `bump = patch|minor|major`, `tag` empty — bump `manifest.json` and
  `package.json`, commit `chore(release): vX.Y.Z`, tag it, build the ZIP and
  publish the GitHub Release.

**B. Locally, with a tag.**

```sh
npm ci && npm test && npm run check
# bump the version in manifest.json and package.json by hand (or run the workflow)
npm run package
git add package.json manifest.json
git commit -m "chore(release): v0.5.0"
git tag -a v0.5.0 -m "v0.5.0"
git push origin main v0.5.0
```

Any pushed tag matching `v*` starts the release workflow: it rebuilds from that
tag, runs the tests, packages the plugin and creates the GitHub Release with
`speak-english-openrouter-<version>.zip` and its `.sha256`.

## Versioning

[Semantic versioning](https://semver.org/): patch for fixes, minor for new
features, major for breaking changes to the plugin API, the data format or the
settings semantics. The version in `manifest.json` and `package.json` must
match; the release workflow checks this for tag builds.

## Local checks

```sh
npm ci
npm test          # node:test, no network and no paid calls
npm run check     # syntax check of every source, test and script file
npm run build     # dist/
npm run package   # release/<id>-<version>.zip + .sha256
```
