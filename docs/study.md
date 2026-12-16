# The upgrade study

The roadmap goal is to replay many real dependency upgrades from open-source
projects and report what shadow-upgrade finds: how often an upgrade that passed
CI still changed behaviour, and how many calls could be compared at all.

This page describes how to run it. Recording runs each project's install and
tests, so it happens in a disposable container; comparing replays the
recordings sandboxed, as `shadow-upgrade check` does.

## Results

The study container ran on 34 real upgrades found with
[`study-find`](#choosing-projects) in December 2026: pull requests from
Dependabot or Renovate that bump `marked`, `date-fns`, `dayjs`, `luxon`,
`semver`, `yaml` or `js-yaml`. 24 could be recorded; those are listed in
[`study/projects.json`](../study/projects.json).

**24 upgrades, 0 with behaviour changes. 5,953 calls compared, 0 changed.**
Four of the upgrades cross a major version (date-fns 3 to 4); the others are
fix or feature releases. None changed what these projects' calls return, and no
change was reported, so there were no false positives to check.

| Case | Compared | Changed | Minor | Unstable | Not replayed |
| --- | ---: | ---: | ---: | ---: | ---: |
| cooks: marked 18.1.3 → 18.3.0 | 3 | 0 | 0 | 0 | 0 |
| staticreturn.github.io: marked 18.3.0 → 18.4.0 | 264 | 0 | 0 | 0 | 0 |
| TripSplit: date-fns 3.6.0 → 4.4.0 | 46 | 0 | 0 | 0 | 0 |
| kid-cal: date-fns 4.1.0 → 4.4.0 | 12 | 0 | 0 | 0 | 0 |
| nikalBudget: date-fns 3.6.0 → 4.4.0 | 13 | 0 | 0 | 0 | 0 |
| job-application-tracker: date-fns 3.6.0 → 4.4.0 | 25 | 0 | 0 | 0 | 0 |
| frisbee-tracker: luxon 3.7.1 → 3.7.2 | 26 | 0 | 0 | 0 | 0 |
| sikutisa.github.io: marked 18.3.0 → 18.4.0 | 10 | 0 | 0 | 0 | 0 |
| hanselwei.dev: marked 18.1.1 → 18.4.0 | 108 | 0 | 6 | 5 | 0 |
| costajohnt.github.io: marked 18.1.2 → 18.4.0 | 59 | 0 | 5 | 21 | 0 |
| dojo: marked 18.2.1 → 18.4.0 | 23 | 0 | 21 | 0 | 0 |
| markdown-html-converter: marked 18.2.0 → 18.4.0 | 12 | 0 | 0 | 0 | 0 |
| html-server: marked 18.2.1 → 18.3.0 | 4013 | 0 | 2898 | 248 | 86 |
| ex-11-05e-dependabot: semver 7.5.0 → 7.5.2 | 1 | 0 | 0 | 0 | 0 |
| eurovis-28: yaml 2.8.1 → 2.9.1 | 36 | 0 | 0 | 0 | 0 |
| uk.thechels.tools: js-yaml 5.5.0 → 5.5.1 | 44 | 0 | 0 | 0 | 0 |
| vega: marked 18.2.1 → 18.4.0 | 20 | 0 | 0 | 0 | 10 |
| hubot-ollama: marked 18.3.0 → 18.4.0 | 94 | 0 | 47 | 0 | 0 |
| jumble-hive: dayjs 1.11.20 → 1.11.23 | 52 | 0 | 26 | 0 | 0 |
| expression-language: dayjs 1.11.21 → 1.11.23 | 8 | 0 | 1 | 0 | 0 |
| Promo_Supply_V2: date-fns 3.6.0 → 4.4.0 | 6 | 0 | 0 | 395 | 0 |
| astro-blog-engine: marked 18.3.0 → 18.4.1 | 1 | 0 | 0 | 0 | 0 |
| tulip: marked 18.4.0 → 18.4.1 | 117 | 0 | 17 | 0 | 0 |
| homepage: luxon 3.6.1 → 3.7.2 | 960 | 0 | 1 | 0 | 0 |

What the other columns mean here:

- **Minor** (3,022 calls): differences reported as `info`, which do not make an
  upgrade unsafe. For `marked` they are the minified class names of objects
  such as `new Marked()` (for example `ne` became `se` between builds); for
  `dayjs` they are info-level differences in the object `dayjs()` returns, and
  for `luxon` one `DateTime.now()`.
- **Unstable** (669 calls): the recorded result could not be reproduced even
  on the old version, so the call was not compared. Most are in html-server
  (248) and Promo_Supply_V2 (395), whose recorded results depend on setup the
  replay cannot see.
- **Not replayed** (96 calls): in html-server and vega the new version asked a
  callback something that was not recorded, and in html-server some callbacks
  were called more than 1,000 times.

10 of the 34 projects could not be recorded. 6 failed to install in the
container: peer-dependency conflicts (2), network errors (2), a pnpm lockfile
that does not match the project's own `overrides`, and a project that needs
pnpm 11 without naming it in `packageManager`. In 4 the tests never loaded
the package from the project's own code, so there was nothing to record.

What this shows: on real projects the tool records and replays thousands of
calls without false alarms. What it does not show yet: how often it catches a
real break, since none of these upgrades had one. The
[examples](../examples/quickcart) show it catching breaking changes on
purpose-built upgrades.

## The quick way: the study container

List the projects in `study/projects.json`, one entry per upgrade, at the
commit **before** the Dependabot or Renovate pull request:

```json
[
  {
    "name": "my-api: dayjs 1.11.10 → 1.11.13",
    "repo": "https://github.com/acme/my-api.git",
    "commit": "3f2c1a9e0b7d4c6e8f1a2b3c4d5e6f7a8b9c0d1e",
    "package": "dayjs",
    "to": "1.11.13",
    "test": "npm test"
  }
]
```

| Field | Meaning |
| --- | --- |
| `name` | Label in the results (defaults to `<repository>: <package>`) |
| `repo` | Anything `git clone` accepts |
| `commit` | The full or short hash of the commit before the upgrade |
| `package`, `to` | The upgraded package and the version it was upgraded to |
| `toDir`, `fromDir` | Instead of npm versions: folders with the new or old version, relative to the projects file (for versions not published yet) |
| `test` | The command that runs the tests; `&&` works |
| `install` | The install command, `""` to skip. By default it follows the lockfile: `npm ci`, `pnpm install --frozen-lockfile` or `yarn install` with a frozen lockfile, all without install scripts |
| `setup` | A command run after install, for what a user adds once (see below) |

Some projects need what a user adds once before recording. `setup` runs after
install, with shadow-upgrade linked into the project's `node_modules`, so
`shadow-upgrade/jest` resolves:

- Jest config in package.json: `"setup": "npm pkg set 'jest.setupFilesAfterEnv[]=shadow-upgrade/jest'"`
- Create React App, which keeps its setup in `src/setupTests`: `"setup": "printf \"\\nrequire('shadow-upgrade/jest');\\n\" >> src/setupTests.ts"`

A test script that sets `NODE_OPTIONS` replaces the recorder's preload; run the
test command directly and keep the value: `NODE_OPTIONS="$NODE_OPTIONS …" npx vitest run`.

Then build and run the container:

```bash
docker build -f study/Dockerfile -t shadow-study .
docker run --rm -v "$PWD/study:/study" shadow-study
```

For each project it clones, checks out, installs and records the tests for that
package, as the unprivileged `node` user in a folder inside the container. A
project that fails at any step is reported and skipped. Then it compares every
upgrade and writes `study/cases.json`, `study/results.md` and
`study/results.json`. CI builds this image and runs it on a sample project on
every change, so the container keeps working.

The results say, for each upgrade, why calls were not compared (the same
reasons as a report). A project whose tests loaded the package but never called
it counts as "nothing recorded", not as a result. The projects that could not be
recorded, and why, are written to `study/not-recorded.json` and listed at the end
of `study/results.md`, so the results show how many candidates were tried.

The clones and recordings live in `/work` inside the container and are deleted
with it. To keep them, for example to look at a recording or re-run one check,
mount a folder there too:

```bash
docker run --rm -v "$PWD/study:/study" -v "$PWD/.study-work:/work" shadow-study
```

If a run stops partway (Docker restarts, the machine sleeps), run it again with
the same `/work` and `--resume`: projects already recorded at their commit are
reused, and only the rest are recorded:

```bash
docker run --rm -v "$PWD/study:/study" -v shadow-study-work:/work shadow-study --resume
```

On Windows and macOS, installing into a folder shared with the host is slow;
a Docker volume (`-v shadow-study-work:/work`) keeps them inside Docker and is
much faster.

Without Docker, `scripts/study-collect.js` does the recording directly; run it
only in a throwaway VM, not on a machine with secrets:

```bash
npm run build
node scripts/study-collect.js study/projects.json --work .study-work --out study/cases.json
node scripts/study.js study/cases.json --out results.md
```

The rest of this page describes the cases file and the comparison, for
recordings you made yourself.

## Choosing projects

[`study/projects.json`](../study/projects.json) lists merged Dependabot pull
requests found with GitHub search. `scripts/study-find.js` does the search and
the first checks below for you, through the GitHub CLI (`gh`, signed in):

```bash
npm run build
node scripts/study-find.js luxon marked dayjs --exclude study/projects.json --out candidates.json
```

It prints why each pull request was skipped (not a direct dependency, no test
script, a fork, a sub-folder), and writes the rest in the projects file format,
with the commit before the upgrade and a Jest `setup` where one is needed. Run
the candidates through the study container: only a candidate whose tests record
calls belongs in `study/projects.json`.

To find upgrades that are more likely to break, add `--major` (only bumps
that cross a major version, or a minor one below 1.0) and `--unmerged` (pull
requests closed without merging, often because the upgrade failed CI; many are
just replaced by a newer bump):

```bash
node scripts/study-find.js js-yaml marked uuid --major --exclude study/projects.json --out breaking.json
```

GitHub's search allows few requests a minute. The script pauses between calls,
waits when GitHub says the rate limit was exceeded, and goes on with the other
packages if one still fails.

By hand, the search is:

```bash
gh search prs "Bump dayjs from" --author "app/dependabot" --merged --limit 20 \
  --json repository,number,title
```

A pull request is a candidate when, at its base commit (`gh api
repos/<owner>/<repo>/pulls/<number> -q .base.sha`):

- the upgraded package is a direct dependency in the root `package.json` (not in
  a sub-folder of a monorepo),
- there is a root lockfile (`package-lock.json`, `pnpm-lock.yaml` or
  `yarn.lock`), so the install gets exactly what the project ran. The
  container installs pnpm and yarn projects with their own tool, at the
  version the `packageManager` field names,
- `scripts.test` runs real tests, and does not wait in watch mode (use
  `npm test -- --run` for a bare `vitest`),
- the tests run in a plain Node container: no database or other service
  (MongoDB, Redis…) and no other toolchain (Java, Python builds),
- the tests use the package. A package only used by build or docs tooling is
  never called by the tests.

About one candidate in seven passed these checks in the first search. Prefer
libraries that compute things (dates, versions, parsing, math), where a changed
result is a real behaviour change.

## Describe the cases

A cases file is a JSON array. Paths are relative to the cases file:

```json
[
  {
    "name": "my-api: dayjs 1.11.10 → 1.11.13",
    "pkg": "dayjs",
    "dir": "projects/my-api/.shadow",
    "from": "1.11.10",
    "to": "1.11.13"
  }
]
```

| Field | Meaning |
| --- | --- |
| `name` | Label in the results table (defaults to `pkg`) |
| `pkg` | The upgraded package |
| `dir` | The project's recordings folder (`.shadow`) |
| `to` / `toDir` | The new version from npm, or a local folder with it (exactly one) |
| `from` / `fromDir` | The baseline; defaults to the recorded version from npm |

[`study/cases.example.json`](../study/cases.example.json) runs the quickcart
demo against the local easydate fixtures, with nothing downloaded.

## Compare

```bash
npm run build
node scripts/study.js study/cases.json --out results.md --json results.json
```

Each case is checked like `shadow-upgrade check`: three sandboxed replays (old,
old again, new). A case that fails, for example because it has no recordings,
is listed as an error and the study goes on. `--cache-dir` keeps installed
versions between runs; `--timeout` limits each replay process.

The Markdown output has one row per upgrade and a summary line:

```
| Case | Upgrade | Verdict | Compared | Changed | Unstable | Not replayed | Changes found |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| quickcart: easydate 2 → 3 | `easydate` 2.0.0 → 3.0.0 | review | 30 | 10 | 0 | 0 | `easydate.format()`, `easydate().add().format()` |

1 upgrade, 1 checked, 1 with behaviour changes. 30 calls compared, 10 changed, 0 unstable, 0 not replayed.
```

`results.json` has the same rows with every count, for further analysis.

## What to report

For each upgrade: whether CI passed, the verdict, the changes found, and
whether a person reading the changes agrees they matter (a true or false
positive). The "not replayed" column shows where the tool cannot help yet;
[troubleshooting.md](troubleshooting.md) lists the reasons.
