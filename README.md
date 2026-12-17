<p align="center">
  <img src="docs/images/banner.svg" alt="shadow-upgrade: catch silent breaking changes before you merge a dependency upgrade" width="100%">
</p>

<p align="center">
  <a href="https://github.com/Priyadharsan-85/shadow-upgrade/actions/workflows/ci.yml"><img src="https://github.com/Priyadharsan-85/shadow-upgrade/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Priyadharsan-85/shadow-upgrade/releases"><img src="https://img.shields.io/github/v/release/Priyadharsan-85/shadow-upgrade?color=8250df" alt="Latest release"></a>
  <a href="https://www.npmjs.com/package/shadow-upgrade"><img src="https://img.shields.io/npm/v/shadow-upgrade?color=cb3837&amp;logo=npm" alt="npm version"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A520-339933?logo=node.js&amp;logoColor=white" alt="Node.js 20 or newer">
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-2ea043" alt="Zero runtime dependencies">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#try-it-in-two-minutes">Demo</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#github-action-for-dependabot-and-renovate-prs">GitHub Action</a> ·
  <a href="#cli-reference">CLI</a> ·
  <a href="docs/how-it-works.md">Internals</a>
</p>

---

Your tests pass, Dependabot says the upgrade is fine, you merge it, and a week
later customers are reading `12/05/2026` as 12 May instead of 5 December.
Nothing crashed. A library simply started *behaving* differently behind the
same function name.

`shadow-upgrade` records how your app **actually** calls its dependencies,
replays those exact calls against the new version, and shows you every call
that now behaves differently, with the line of your code that made it.

<p align="center">
  <img src="docs/images/check-output.svg" alt="Terminal output: shadow-upgrade check easydate 2.0.0 → 3.0.0 compared 30 calls; easydate.format() at src/invoice.js:5 and easydate().add().format() at src/tracking.js:5 now return MM/DD/YYYY instead of DD/MM/YYYY, each shown with the matching line from the package changelog" width="980">
</p>

<sub>Real output from [`examples/quickcart`](examples/quickcart). `src/checkout.js`
passes an explicit format, is unaffected, and is correctly not reported.</sub>

## Why this exists

| The problem | What happens today | What shadow-upgrade does |
| --- | --- | --- |
| **Tests miss most library usage.** Tests exercise only about 58% of direct and 20% of transitive dependency calls ([arXiv:2109.11921](https://arxiv.org/abs/2109.11921)). | The upgrade PR is green because the changed path was never tested. | Records the calls your app *really* makes, from tests, scripts or a staging server. |
| **Static tools cannot see behaviour.** | API-diff tools catch renamed or removed functions, but not a function that returns something different. | Runs the old and new versions on the same inputs and diffs the results. |
| **Record-and-replay works, but only in research.** [GILESI](https://arxiv.org/abs/2507.20814) reports 96% recall on seeded behavioural breaks. | The published tools are Java research prototypes. | Brings the idea to Node.js as a CLI and a GitHub Action you can run today. |

## How it works

<p align="center">
  <img src="docs/images/how-it-works.svg" alt="Four stages: record calls through a proxy, replay them in sandboxes twice on the old version and once on the new one, compare, and report" width="100%">
</p>

1. **Record.** `shadow-upgrade record -- npm test` preloads a tiny hook. When
   your code `require`s or `import`s a tracked package, it gets back a transparent proxy that
   records each call: arguments, result or error, and the `file:line` of your
   code. Calls on returned objects are followed too, so chains like
   `dayjs(x).add(1, 'day').format()` are recorded as a chain. Secrets
   (passwords, tokens, API keys, card numbers) are redacted before anything is
   written.
2. **Replay.** For a target version, the old and new versions are installed
   into isolated sandboxes (install scripts disabled). The recorded calls run in
   separate Node processes with a minimal environment and the recorded time
   zone.
3. **Compare.** The old version is replayed **twice**. If those two runs
   disagree, the call depends on time, randomness or hidden state, so it is
   marked *unstable* and never reported as a change. Stable calls are diffed
   structurally against the new version.
4. **Report.** Changes are grouped by function and kind of change, sorted by
   severity, and rendered as text, a Markdown pull request comment, or JSON.
   When the new version ships a changelog, each change is shown with the lines
   that mention it, so you see what the authors said next to what your code
   will actually get. Only the installed files are read; nothing is fetched.

### What happens to each recorded call

```mermaid
flowchart TD
    A([recorded call]) --> B{replayable?}
    B -- "no: e.g. a promise the library never waited for" --> S[not replayed]
    B -- yes --> C{old run A equals old run B?}
    C -- no --> U[unstable: ignored]
    C -- yes --> E{"recorded exactly, but the old run<br/>no longer matches the recording?"}
    E -- yes --> U
    E -- no --> R{did the new run reach the call?}
    R -- "no: an earlier call in its chain changed" --> S
    R -- yes --> D{diff old vs new}
    D -- equal --> SAME[same]
    D -- "new property, internal state" --> INFO[info]
    D -- "same type, different value" --> CH[changed]
    D -- "throws, type changed, property removed" --> BR[breaking]

    classDef same fill:#dafbe1,stroke:#2ea043,color:#1f2328
    classDef info fill:#ddf4ff,stroke:#0969da,color:#1f2328
    classDef changed fill:#fff8c5,stroke:#bf8700,color:#1f2328
    classDef breaking fill:#ffebe9,stroke:#cf222e,color:#1f2328
    classDef ignored fill:#eaeef2,stroke:#8c959f,color:#1f2328
    class SAME same
    class INFO info
    class CH changed
    class BR breaking
    class U,S ignored
```

This is why the tool stays quiet: it only reports differences it has shown to
be caused by the version change.

| Severity | Meaning | Example |
| --- | --- | --- |
| ✖ **breaking** | A call now throws, a value changed type, or a property disappeared | `parse('nope')` returned an invalid `Date`, now it throws `RangeError` |
| ▲ **changed** | Same type, different value | `format(d)` returned `"01/12/2026"`, now `"12/01/2026"` |
| ℹ **info** | New properties, or a library object's internal state changed | A returned object gained a new `quarter` field |

## Quick start

Requires Node.js 20 or newer.

```bash
npm install --save-dev shadow-upgrade
```

Then, in your project:

```bash
# 1. Record while your tests (or dev server, or a script) run
npx shadow-upgrade record -- npm test

# 2. See what was recorded
npx shadow-upgrade stats

# 3. Check an upgrade before merging it
npx shadow-upgrade check dayjs --to 1.11.13
npx shadow-upgrade check dayjs --to latest --format markdown --output report.md
```

<details>
<summary>Install from source instead</summary>

```bash
git clone https://github.com/Priyadharsan-85/shadow-upgrade.git
cd shadow-upgrade && npm install && npm run build && npm link
```

</details>

## Try it in two minutes

[`examples/quickcart`](examples/quickcart) is a tiny shop that formats invoice,
delivery and receipt dates with a fixture library whose version 3 silently
switches its default date order.

```bash
npm install && npm run build
cd examples/quickcart && npm install
node ../../dist/cli/index.js record -- node index.js
node ../../dist/cli/index.js check easydate \
  --from-dir ../../test/fixtures/easydate-2 --to-dir ../../test/fixtures/easydate-3
```

You get the report shown at the top of this page.

<a id="recording"></a>
### Recording tips

- **Tests run with Jest?** Add one line to the Jest config:
  `"setupFilesAfterEnv": ["shadow-upgrade/jest"]`. Jest loads modules without
  Node's loader, so this is how `record` sees them. It does nothing when you are
  not recording, so it can stay. `doctor` and `record` remind you if it is missing.
  Works with Jest 26 and later, and with Jest's ES module mode
  (`--experimental-vm-modules`) from Jest 27.
  With Create React App, add `import 'shadow-upgrade/jest';` to `src/setupTests.js` instead.
- **Check the setup first** with `npx shadow-upgrade doctor`: Node version,
  package.json and lockfile, the recordings folder and git, in one list.
- **Record more than your tests.** Run the recorder against a staging server or a
  replay of real traffic for a few minutes. Real usage is where tests are
  thinnest.
- **Sample long runs** with `--sample 5%` to record only a share of call
  chains, and cap the size with `--max-calls` (default 20000 per package per
  process). Identical calls from the same line are stored once anyway.
- **Choose packages** with `--packages dayjs,lodash` (default: all
  `dependencies` in `package.json`).
- **Commit recordings** (`.shadow/`) if you want CI to use them, or let the
  GitHub Action record on the base branch for you.
- **After an upgrade is merged,** record again so the new version becomes the
  baseline, then drop the old recordings with `clean dayjs --keep-latest` (or
  `clean dayjs@1.11.10`). Add `--dry-run` to see what would be deleted.
- **Custom sensitive fields:** `--redact-keys aadhaar,pan`.
- **Recording a real server?** Read [Recording real traffic](docs/production.md)
  first: what to record, sample rates from measured costs, and preloading with
  `NODE_OPTIONS=--require shadow-upgrade/register`.

### Optional: explanations from a model on your machine

Every report already quotes the package's own changelog next to each change.
If you also want a one-line guess at what it means for your app, add
`--explain` and run [Ollama](https://ollama.com) locally:

```bash
ollama pull llama3.2
npx shadow-upgrade check dayjs --to latest --explain
npx shadow-upgrade check dayjs --to latest --explain --explain-model qwen2.5
```

- **Off by default**, and **nothing leaves your machine**: only `localhost` /
  `127.0.0.1` addresses are accepted (`--explain-url`, or `SHADOW_OLLAMA_URL`).
  Any other address is refused before anything runs.
- **What the model sees:** for each important change, its label, the summary,
  one recorded example (already redacted) and the changelog lines that mention
  it. Not your source code.
- **Treat the answer as a guess.** It is shown as "A local model's guess (may
  be wrong)" and, in pull request comments, only as code. If the model is not
  running, the report says so and is otherwise unchanged.
- Not used by the GitHub Action: hosted runners have no local model.

## GitHub Action for Dependabot and Renovate PRs

```mermaid
sequenceDiagram
    autonumber
    participant Bot as Dependabot / Renovate
    participant CI as GitHub Actions
    participant SU as shadow-upgrade
    Bot->>CI: opens PR: easydate 2.0.0 → 3.0.0
    CI->>SU: run the action
    alt record-command is set
        SU->>SU: record on the base branch (e.g. npm test)
    else
        SU->>SU: use recordings committed in .shadow/
    end
    SU->>SU: compare package.json and the lockfile of base and head
    loop every upgraded dependency with recordings
        SU->>SU: replay old ×2 and new ×1, then compare
    end
    SU-->>CI: job summary, pass or fail by fail-on
    SU-->>Bot: one PR comment, updated on every push
```

```yaml
name: Shadow Upgrade
on: pull_request

permissions:
  contents: read
  pull-requests: write

jobs:
  shadow-upgrade:
    if: github.actor == 'dependabot[bot]' || github.actor == 'renovate[bot]'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - run: npm ci
      - uses: Priyadharsan-85/shadow-upgrade@v1 # or pin an exact release, e.g. @v1.0.4
        with:
          record-command: npm test # records on the base branch; omit to use committed recordings
          fail-on: breaking         # or: changed, never
```

| Input | Default | Description |
| --- | --- | --- |
| `record-command` | *(empty)* | Command to record on the base revision. Empty: use committed recordings. |
| `fail-on` | `breaking` | Fail the job on `breaking`, on any `changed` behaviour, or `never`. `changed` also fails when an upgrade could not be verified. |
| `recordings-dir` | `.shadow` | Recordings folder, relative to the repository root. |
| `base-ref` | PR base branch | Revision before the upgrade. |
| `comment` | `true` | Post or update one pull request comment with the report. |
| `github-token` | `github.token` | Token used to comment. |

Besides the comment and the job summary, each change is annotated at the lines
of your code that make the call (`src/invoice.js` line 5): an error for a
breaking change, a warning for the others, at most ten per run. They appear in
the run's summary with a link to the line.

Outputs: `report` (path of the Markdown report), `json-report` (path of the
[JSON report](docs/json-report.md)) and `exit-code` (`0` ok, `1` fail-on
reached, `2` error). For example, to label pull requests with a breaking change:

```yaml
      - uses: Priyadharsan-85/shadow-upgrade@v1
        id: shadow
        with:
          fail-on: never
      - name: Label breaking upgrades # needs permissions: pull-requests: write
        env:
          JSON_REPORT: ${{ steps.shadow.outputs.json-report }}
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
        run: |
          if jq -e 'any(.results[]; .verdict == "breaking")' "$JSON_REPORT"; then
            gh pr edit "$PR" --add-label breaking-upgrade
          fi
```

<details>
<summary><b>What the pull request comment looks like</b> (real report from the demo)</summary>

<br>

### Shadow Upgrade: `easydate` 2.0.0 → 3.0.0

🟡 **Behaviour changes found. Please review them before merging.**

| Calls compared | Same | Changed | Unstable | Not replayed |
| ---: | ---: | ---: | ---: | ---: |
| 30 | 20 | 10 | 0 | 0 |

#### 1. 🟡 `easydate.format()` · changed

The return value changed: "01/12/2026" → "12/01/2026".

- **Calls affected:** 5
- **Where:** `src/invoice.js:5` (5)
- **The changelog says:**
  - 3.0.0: `` `format()` now defaults to the US order, `MM/DD/YYYY`. Pass a pattern to keep the old order. ``

````text
easydate.format(1796083200000)
  2.0.0: "01/12/2026"
  3.0.0: "12/01/2026"
  at src/invoice.js:5
````

#### 2. 🟡 `easydate().add().format()` · changed

The return value changed: "03/12/2026" → "12/03/2026".

- **Calls affected:** 5
- **Where:** `src/tracking.js:5` (5)
- **The changelog says:**
  - 3.0.0: `` `format()` now defaults to the US order, `MM/DD/YYYY`. Pass a pattern to keep the old order. ``

````text
easydate(1796083200000).add(2).format()
  2.0.0: "03/12/2026"
  3.0.0: "12/03/2026"
  at src/tracking.js:5
````

<details><summary>What CHANGELOG.md says from 2.0.0 to 3.0.0</summary>

````text
3.0.0
### Changed

- `format()` now defaults to the US order, `MM/DD/YYYY`. Pass a pattern to keep the old order.
- `DEFAULT_FORMAT` follows the new default.
- `parse()` throws a `RangeError` for text that is not a date, instead of returning an invalid date.
- `info()` returns `quarter` instead of `weekend`.
- `toUnix()` returns milliseconds.
- `sortBy()` sorts newest first.

2.5.0
### Added

- `nextBusinessDay()` skips weekends.
````

</details>

<sub>Replayed 30 recorded calls (recorded on 2.0.0) in 0.3s · Unstable calls give different results on every run and are not counted as changes</sub>

</details>

## CLI reference

| Command | What it does |
| --- | --- |
| `record -- <command>` | Runs the command with the recorder preloaded |
| `check <pkg> --to <version>` | Replays the recorded calls on the recorded and target versions |
| `review --base <revision>` | Checks every upgraded dependency between two revisions (CI) |
| `stats [<package>]` | Lists recorded packages, call counts and when each was last recorded (`--json` for scripts) |
| `clean [<package>[@<version>]]` | Deletes all recordings, those of one package or version, older sessions (`--older-than <days>`) or all but the newest version (`--keep-latest`) |
| `doctor` | Checks that this project and Node can record and replay: Node version, package.json and lockfile, recordings folder, git (`--json` for scripts) |

Exit codes: `0` ok, `1` the `--fail-on` level was reached, `2` usage or runtime
error. Run `shadow-upgrade <command> --help` for every option.

`check` and `review` print a report for people (`--format text` or
`markdown`) and can write one for scripts at the same time with
`--json-output <file>`; its fields are listed in
[docs/json-report.md](docs/json-report.md).

When no recorded call can be compared on both versions (every call is unstable
or not replayed), the verdict is **unknown**: the upgrade was not verified.
This prints a warning (a workflow annotation in GitHub Actions) and fails only
with `--fail-on changed`.

## Programmatic API

```ts
import { analyze, renderMarkdown } from 'shadow-upgrade';

const report = await analyze({ pkg: 'dayjs', dir: '.shadow', to: { kind: 'npm', spec: '1.11.13' } });
console.log(report.verdict); // 'safe' | 'review' | 'breaking' | 'unknown'
console.log(renderMarkdown(report));
```

## Limitations (honest list)

- **`import` is recorded on Node 22.15+ / 23.5+**, and replaying an ES module
  package needs Node 22.12+; `require` works everywhere. Named constants
  imported from an ES module (`import { VERSION }`) are not recorded, because
  they are bound once at import time; reads through a default export
  (`lib.VERSION`) are.
- **Test runners:** Node's own test runner, mocha and Vitest are recorded as
  they are; Jest needs one line in its config (see [Recording tips](#recording-tips)).
  Under Jest, call sites in files Babel transforms can point a few lines off.
- **Callbacks are replayed from what they answered**, not re-run. If the new
  version calls a callback with inputs the old one never used, that is
  reported as a change, naming the argument that differs from the closest
  recorded one (`args[0].raw` changed: "# One\n\n" → "# One"), so you can
  tell whether your callback uses it. What the call would then return is
  unknown. Functions inside options objects or arrays, up to
  three levels down (`{ key: fn }`, `[step1, step2]`,
  `{ hooks: { onDay: fn } }`), are callbacks too: the library gets a copy of
  those objects for recorded calls. Async callbacks and promise arguments are
  replayed as promises that settle as the recorded ones did, as long as the
  library waited for them. Callbacks a library stores and calls later
  (`marked.use({ renderer })` and then `marked.parse()`) are answered from
  what they answered in that later call, when it calls them synchronously.
  Functions nested deeper than that are not replayed.
- **Replay is sandboxed with Node's permission model**, so it needs Node
  22.13+ or 23.5+ (recording works on Node 20; `--no-sandbox` replays
  unconfined on older Node): replayed
  code cannot write files, start processes or load native addons, and such calls
  count as "not replayed". Network access is not restricted, so replay works
  best for libraries that compute things: dates, formatting, parsing,
  validation, math, URLs, serialization. Do not record packages that send email
  or write to your database. See [SECURITY.md](SECURITY.md).
- **Property reads are recorded on the exports** (`lib.VERSION`,
  `lib.defaults.format`) **and on objects the library returned**
  (`date.weekday`, `parse(url).searchParams`), one level at a time. Reads the
  library makes itself, and properties read with symbols, are not.
- **`review` checks direct `dependencies` and `optionalDependencies`** of the
  root package and, in a workspace project (`workspaces` in package.json or
  `pnpm-workspace.yaml`), of every workspace package. Exact versions come from
  the root `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml` (v5 to
  v9) or `yarn.lock` (classic and Berry). Transitive dependencies are not
  checked.

## Status

shadow-upgrade is **stable** (1.0). What that means in practice:

- **Ready:** the CLI and the GitHub Action, end to end, on Linux, macOS and
  Windows with Node 20, 22 and 24 (every release is tested on all nine). Recording
  never changes what your app does; replay runs sandboxed. Releases on npm carry
  signed provenance.
- **Use with care:** recording production traffic. Read
  [Recording real traffic](docs/production.md) and use `--sample`; see the
  measured costs on the [performance page](docs/performance.md).
- **Measured on real upgrades:** the [upgrade study](docs/study.md#results)
  replayed 33 real Dependabot and Renovate upgrades from open-source projects
  (46,211 calls compared). It caught the one real break among them (js-yaml 3
  → 5, whose `safeLoad` was removed), flagged two marked upgrades for a review
  that showed the difference was harmless, and found the other 30 safe. One
  real break is not yet a catch rate; the [examples](examples/quickcart) show
  more kinds of breaking changes.
- **Stable to build on:** commands and command-line flags, the GitHub Action's
  inputs and outputs, the [recording format](docs/recording-format.md#stability)
  (v1) and the [JSON report](docs/json-report.md#stability) (`schemaVersion`
  1). They follow semver: options and fields can be added; removing or changing
  one needs a new major version.
- **Can improve in any release:** the wording of the text and Markdown
  reports, which are written for people. Scripts should read the JSON report.

**Tried it on your project?** [Tell us how it went](https://github.com/Priyadharsan-85/shadow-upgrade/issues/new?template=tried-it.yml):
whether it recorded, and whether the verdict was right. A false alarm or a
missed break is the most useful thing to hear about. Every Markdown report links
the same form.

## Roadmap

- [x] Publish to npm
- [x] ESM support through Node's module hooks
- [x] Recording from production-like traffic with sampling
  ([`record --sample`](#recording-tips), 0.3.0)
- [x] Optional local-LLM explanations that link a change to the changelog entry
  ([`--explain`](#optional-explanations-from-a-model-on-your-machine), 0.6.0)
- [x] Replay callbacks nested inside object arguments
  ([#42](https://github.com/Priyadharsan-85/shadow-upgrade/issues/42), 0.8.0)
- [x] Check the dependencies of workspace packages in `review`
  ([#43](https://github.com/Priyadharsan-85/shadow-upgrade/issues/43), 0.8.0)
- [x] A study replaying real Dependabot upgrades from open-source projects
  ([33 upgrades so far](docs/study.md#results), 1.0.0)
- [ ] Grow the study to hundreds of upgrades, with more that break

## Documentation

| Document | For |
| --- | --- |
| [How it works](docs/how-it-works.md) | Contributors: one call followed from recording to report |
| [Recording format](docs/recording-format.md) | Tool authors: the v1 `.jsonl` format |
| [JSON report](docs/json-report.md) | Tool authors: every field of `--format json` |
| [Recording real traffic](docs/production.md) | Operators: recording staging or production servers safely |
| [Troubleshooting](docs/troubleshooting.md) | Nothing recorded, unstable or skipped calls, CI problems |
| [Performance](docs/performance.md) | What recording costs per call, and how to record real traffic |
| [The upgrade study](docs/study.md) | Researchers: comparing many recorded upgrades at once |
| [Contributing](CONTRIBUTING.md) | Setting up, testing, sending a pull request |
| [Security](SECURITY.md) | Reporting a vulnerability, safe use |
| [Changelog](CHANGELOG.md) | What changed in each release |

## Development

```bash
npm install
npm test        # builds, then runs every test with the built-in node:test runner
```

There are no runtime dependencies.

## License

[MIT](LICENSE) © G Priyadharsan
