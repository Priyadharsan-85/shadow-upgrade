# Contributing

Thanks for helping. Issues, ideas and pull requests are all welcome.

## Setup

```bash
git clone https://github.com/Priyadharsan-85/shadow-upgrade.git
cd shadow-upgrade
npm install
npm test
```

`npm test` compiles `src/` and `test/` with TypeScript and runs every test with
the built-in `node:test` runner. Run one file with
`npm run build && npm run build:test && node scripts/run-tests.js analyze`.

## Ground rules

- **No runtime dependencies.** The recorder runs inside other people's apps;
  every dependency is a risk to them.
- **The recorder must never break the app.** Anything that can fail while
  recording is caught and turned into a skipped or lossy record.
- **Prefer silence to false alarms.** If the tool cannot prove a difference was
  caused by the version change, it must not report it as a change.
- **Every behaviour change needs a test.** The fixture libraries in
  `test/fixtures/` are a good place to add a new kind of silent change.
- **Formats are a promise.** The recording format and the JSON report are
  stable under semver (see the *Stability* sections of
  [docs/recording-format.md](docs/recording-format.md#stability) and
  [docs/json-report.md](docs/json-report.md#stability)). Add fields; do not
  remove or rename them. Tests fail when a field the code writes is missing from
  those pages, and when a public export of the package disappears.

## Good first contributions

- A fixture pair showing a kind of silent change the tool does not catch yet
- Better summaries for a specific kind of difference
- Recording ES modules on Node versions without `module.registerHooks`
- Trying the tool on a real upgrade and opening an issue with what you found

## Releasing (maintainers)

1. Bump `version` in `package.json` and `package-lock.json` (`npm version
   <x.y.z> --no-git-tag-version`), and give the `Unreleased` section in
   `CHANGELOG.md` that version and the date (`npm run check:changelog`
   confirms it is ready). Merge this to `main`.
2. Create a GitHub release with the tag `v<x.y.z>` on `main`, using the
   changelog section as the notes.
3. The [Release workflow](.github/workflows/release.yml) checks that the tag
   matches `package.json` and that `CHANGELOG.md` has a dated section for it, checks the packed tarball (`npm run check:package`,
   which you can also run locally after `npm run build`), runs the tests,
   publishes to npm with provenance,
   and moves the `v<major>` tag that Action users follow. Mark the release as a
   pre-release to publish under the npm `next` tag and leave `v<major>` alone.

Publishing uses npm's trusted publishing: no token or secret is stored. It
needs the package's Trusted Publisher on npmjs.com set to GitHub Actions, user
`Priyadharsan-85`, repository `shadow-upgrade`, workflow `release.yml`, with no
environment. Re-running a failed release reuses that release's workflow file, so
a fix to the workflow needs a new release.

## Commit messages

Conventional commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`) with a short
imperative subject.
