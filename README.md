# shadow-upgrade

**Catch silent breaking changes before you merge a dependency upgrade.**

Your tests pass, Dependabot says the upgrade is fine, you merge it, and a week
later customers are reading `12/05/2026` as 12 May instead of 5 December.
Nothing crashed. A library simply started *behaving* differently behind the
same function name.

`shadow-upgrade` records how your app **actually** calls its dependencies,
replays those exact calls against the new version, and shows you every call
that now behaves differently, with the line of your code that made it.

```text
$ shadow-upgrade check easydate --to 3.0.0

shadow-upgrade · easydate 2.0.0 → 3.0.0
REVIEW  Behaviour changes found. Review them before merging.

  compared 25 · same 15 · changed 10 · unstable 0 · not replayed 0

  ▲ easydate.format()  changed  (5 calls)
    The return value changed: "01/12/2026" → "12/01/2026".
    at src/invoice.js:2 (5×)
    e.g. easydate.format(1796083200000)
      2.0.0 → "01/12/2026"
      3.0.0 → "12/01/2026"

  ▲ easydate().add().format()  changed  (5 calls)
    The return value changed: "03/12/2026" → "12/03/2026".
    at src/tracking.js:2 (5×)
    e.g. easydate(1796083200000).add(2).format()
      2.0.0 → "03/12/2026"
      3.0.0 → "12/03/2026"
```

*(Real output from the end-to-end test app in this repository. `src/checkout.js`
passes an explicit format, is unaffected, and is correctly not reported.)*

## Why this exists

- **Tests miss most library usage.** A study of real Java projects found tests
  exercise only about 58% of direct and 20% of transitive dependency calls
  ([arXiv:2109.11921](https://arxiv.org/abs/2109.11921)).
- **Static tools cannot see behaviour.** API-diff tools catch renamed or removed
  functions, but a function that keeps its signature and returns something
  different is invisible to them.
- **Research has shown record-and-replay works**
  ([GILESI](https://arxiv.org/abs/2507.20814) reports 96% recall on seeded
  behavioural breaks), but the published tools are Java research prototypes.
  shadow-upgrade brings the idea to Node.js as a tool you can run today.

## How it works

```text
 1. RECORD                     2. REPLAY                          3. COMPARE
 ┌──────────────────────┐     ┌────────────────────────────┐     ┌──────────────────────────┐
 │ your app / tests     │     │ sandbox: easydate@2.0.0 ×2 │     │ old run A == old run B?  │
 │   require('easydate')│ ──▶ │ sandbox: easydate@3.0.0 ×1 │ ──▶ │   no  → unstable, ignore │
 │   ↳ proxy records    │     │ same calls, same arguments │     │   yes → diff old vs new  │
 │     every call       │     │ separate Node processes    │     │ group, explain, report   │
 └──────────────────────┘     └────────────────────────────┘     └──────────────────────────┘
        .shadow/*.jsonl
```

1. **Record.** `shadow-upgrade record -- npm test` preloads a tiny hook. When
   your code `require`s a tracked package, it gets back a transparent proxy that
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
   structurally against the new version. Results are grouped by function and
   kind of change, with severities:
   - **breaking:** a call now throws, a value changed type, a property disappeared
   - **changed:** same type, different value
   - **info:** new properties or a library object's internal state changed

## Quick start

Requires Node.js 20 or newer. Until the first npm release, install from source:

```bash
git clone https://github.com/Priyadharsan-85/shadow-upgrade.git
cd shadow-upgrade && npm install && npm run build && npm link
```

Then, in your project:

```bash
# 1. Record while your tests (or dev server, or a script) run
shadow-upgrade record -- npm test

# 2. See what was recorded
shadow-upgrade stats

# 3. Check an upgrade before merging it
shadow-upgrade check dayjs --to 1.11.13
shadow-upgrade check dayjs --to latest --format markdown --output report.md
```

<a id="recording"></a>
### Recording tips

- **Record more than your tests.** Run the recorder against a staging server or a
  replay of real traffic for a few minutes. Real usage is where tests are
  thinnest.
- **Choose packages** with `--packages dayjs,lodash` (default: all
  `dependencies` in `package.json`).
- **Commit recordings** (`.shadow/`) if you want CI to use them, or let the
  GitHub Action record on the base branch for you.
- **Custom sensitive fields:** `--redact-keys aadhaar,pan`.

## GitHub Action for Dependabot and Renovate PRs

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
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - uses: Priyadharsan-85/shadow-upgrade@main
        with:
          record-command: npm test # records on the base branch; omit to use committed recordings
          fail-on: breaking         # or: changed, never
```

The action detects which dependencies the PR upgrades, checks each one that has
recordings, writes the report to the job summary, and posts (or updates) one
comment on the pull request.

## CLI reference

| Command | What it does |
| --- | --- |
| `record -- <command>` | Runs the command with the recorder preloaded |
| `check <pkg> --to <version>` | Replays the recorded calls on the recorded and target versions |
| `review --base <revision>` | Checks every upgraded dependency between two revisions (CI) |
| `stats` | Lists recorded packages and call counts |
| `clean` | Deletes recordings |

Exit codes: `0` ok, `1` the `--fail-on` level was reached, `2` usage or runtime
error. Run `shadow-upgrade <command> --help` for every option.

## Programmatic API

```ts
import { analyze, renderMarkdown } from 'shadow-upgrade';

const report = await analyze({ pkg: 'dayjs', dir: '.shadow', to: { kind: 'npm', spec: '1.11.13' } });
console.log(report.verdict); // 'safe' | 'review' | 'breaking' | 'unknown'
console.log(renderMarkdown(report));
```

## Limitations (honest list)

- **CommonJS `require` is recorded.** Packages loaded only through ESM `import`
  are not recorded yet (planned: Node module customization hooks).
- **Calls with callbacks or promises as arguments are not replayed** (for
  example `_.map(list, fn)`); they are counted as "not replayed".
- **Side effects are not sandboxed beyond a separate process.** Replay works best
  for libraries that compute things: dates, formatting, parsing, validation,
  math, URLs, serialization. Do not record packages that send email or write to
  your database.
- **Property reads are not recorded**, only calls. A changed constant shows up
  only through the calls that use it.

## Roadmap

- ESM support through `module.register` hooks
- Recording from production-like traffic with sampling
- Optional local-LLM explanations that link a change to the changelog entry
- A study: replaying hundreds of real Dependabot upgrades from popular projects

## Development

```bash
npm install
npm test        # builds, then runs every test with the built-in node:test runner
```

There are no runtime dependencies. See [docs/how-it-works.md](docs/how-it-works.md)
for the internals and [CONTRIBUTING.md](CONTRIBUTING.md) to get involved.

## License

[MIT](LICENSE) © G Priyadharsan
