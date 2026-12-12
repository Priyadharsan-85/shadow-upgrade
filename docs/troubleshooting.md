# Troubleshooting

Each section starts with the message shadow-upgrade prints, then lists the
usual causes in the order worth checking.

Start with `shadow-upgrade doctor`: it checks the Node version (import
recording, the replay sandbox), package.json and its lockfile, the recordings
folder and git, and says what to fix.

## Recording

### `no calls were recorded`

1. **The package is not on the list.** By default `record` watches the
   `dependencies` in `package.json`. A package in `devDependencies`, or a
   project without a `package.json`, needs `--packages`:
   `shadow-upgrade record -p dayjs -- npm test`.
2. **Your code never loads it; another package does.** Only calls made by your
   own code are recorded, not calls between packages in `node_modules`. With
   `--debug` the recorder says so:
   `not recording dayjs where another package (some-wrapper) loads it`. Add
   `--include-dependencies` to record those calls too.
3. **The package is loaded with `import` on an older Node.** ES module imports
   are recorded on Node 22.15+ / 23.5+. On older versions, the message says so
   and only `require()` is recorded.
4. **The command did not run your code in a Node process that inherited the
   environment.** The recorder is loaded through `NODE_OPTIONS`. A tool that
   clears the environment, or a test runner with its own module system, may
   never load it. Vitest is supported as it is. **Jest** loads modules itself:
   add `"setupFilesAfterEnv": ["shadow-upgrade/jest"]` to its config (with
   Create React App, `import 'shadow-upgrade/jest';` in `src/setupTests.js`);
   `record` and `doctor` say so when a script runs Jest without it.
5. **The test script sets `NODE_OPTIONS` itself**, as in
   `NODE_OPTIONS=--max-old-space-size=4096 jest`. That replaces the value
   `record` set. Keep it instead:
   `NODE_OPTIONS="$NODE_OPTIONS --max-old-space-size=4096" jest`.
   `record` names them when nothing was recorded, and
   `shadow-upgrade doctor` checks for them before you record.

To see what the recorder does, add `--debug`. It prints
`[shadow-upgrade] watching …` when it starts, and `recording <package>@<version>`
the first time your code loads a package. If neither line appears, the recorder
was not loaded in the process that runs your code.

### `could not determine the version of <package>; not recording it`

Shown with `--debug`. The package's `package.json` could not be found or has no
`version`. This happens with linked or unusual installs; install the package
normally (`npm install`) and record again.

### `Cannot write recordings to <folder>`

`record` checks the recordings folder before running your command. Choose a
folder you can write to with `--dir`. If the folder becomes unwritable while
the command runs (for example a full disk), the recorder prints one warning,
`could not write …: Recording to this folder stops; the application is not
affected`, and your application keeps running.

### `No packages to record. Pass --packages or add dependencies to package.json.`

There is no `package.json` with `dependencies` in the current folder. Run the
command from your project root, or name the packages with `--packages`.

## Checking

### `No recordings found for "<package>" in <folder>`

`check` looks in `.shadow` in the current folder. Record first, run `check` from
the same folder, or point to the recordings with `--dir`.

### `No recordings of "<package>" <version>. Recorded versions: <versions>.`

`--recorded` names a version that was never recorded. Pass one of the versions
listed, or leave `--recorded` out to use the version with the most calls.
`shadow-upgrade stats <package>` shows them all.

### `N record(s) use recording format v2, which this version of shadow-upgrade (format v1) does not read`

The recordings were made by a newer shadow-upgrade than the one running the
check (for example, `record` ran through `npx shadow-upgrade@latest` and
`check` through an older version pinned in `package.json`). Those records are
ignored. Run both commands with the same version, or upgrade the one that
checks. When every record is newer, the check stops with this message instead
of reporting nothing.

### `N recording line(s) could not be read and were ignored`

A process was killed while it was writing (a crash, `kill -9`, an out-of-memory
kill), so the last line of a file is cut off. The rest of the recording is
used. Nothing needs to be done, unless the count is large: then a process is
being killed often while recording.

### Many calls are `unstable`

A call is unstable when two runs of the **old** version disagree, or when the
old version no longer gives the result that was recorded. The report never
counts these as changes. Common causes:

- the call depends on the current time or on randomness (`now()`, ids);
- the call depends on state set up earlier in a way replay cannot see, such as
  a plugin registered with a callback or a global configured by your app;
- the recording was made with a different version than the baseline. The
  report then warns: `Calls were recorded with X but the baseline is Y`, and
  `shadow-upgrade doctor` points it out before you check. Pass
  `--from <recorded version>` so the baseline is the version you recorded.

### Many calls are `not replayed`

The report lists the reasons under the totals, most common first (in pull
request comments, under "Why N calls were not compared"). The JSON report
(`--format json --calls`) gives the reason for each call. The usual ones:

| Reason | What it means |
| --- | --- |
| `blocked by the replay sandbox (…)` | The call writes files, starts processes or loads native addons, which the sandbox forbids. It would fail the same way on every version. Use `--no-sandbox` only for libraries you trust; see [SECURITY.md](../SECURITY.md) |
| `depends on a library object that was not produced` | An earlier call in the same chain failed or was skipped, so the object this call was made on does not exist |
| `a promise argument had not settled when the call finished` | The library did not wait for a promise you passed, so its value was never known |
| `a callback's promise had not settled when the call finished` | The same, for a promise your callback returned |
| `a callback returned a function or promise` | The answer cannot be stored |
| `a callback was called more than 1000 times` | The log would be too large |
| `the package is an ES module, which needs Node 22.12 or newer to replay` | Upgrade Node for the replay, or record and check a CommonJS build |
| `the package uses top-level await, so it cannot be loaded for replay` | Replay loads packages synchronously |

### `cannot confine replayed code: the sandbox needs Node 22.13+ or 23.5+`

The Node running `check` or `review` has no stable permission model, so it
cannot confine the code it replays, and it refuses to replay. Run checks on
Node 22.13 or newer (in GitHub Actions, `actions/setup-node` with
`node-version: 22`). Recording still works on Node 20, so an app that cannot
upgrade yet can be recorded there and checked elsewhere. To replay without the
sandbox anyway, pass `--no-sandbox`; see [SECURITY.md](../SECURITY.md).

### `Replay on <version> timed out`

A replay process took longer than `--timeout` (120 seconds by default).
Finished calls are kept, and unfinished ones are reported as not replayed. A
long recording, or a call that waits on the network, are the usual causes.
Raise `--timeout` or record fewer calls with `--sample`.

## Pull requests (`review` and the GitHub Action)

### `✂️ Shortened to fit a pull request comment`

GitHub rejects comments longer than 65,536 characters. When the full report is
longer (many changes, several upgrades, a long changelog range), the comment
shows fewer change groups and leaves out the collapsed sections, or, for very
large pull requests, one line per upgrade. The GitHub Action keeps the full
report in the job summary of the workflow run (`review --summary-output`).
Elsewhere, run `shadow-upgrade review` locally for the full report.

### `Could not read package.json at "<revision>"`

The base revision is not in the clone. In GitHub Actions, check out with
`fetch-depth: 0`, or fetch the base branch before running `review`.

### An upgrade is listed under "no recordings"

`review` found the upgrade but there are no recordings for that package in
`.shadow` (or `--dir`). `shadow-upgrade stats <package>` shows what is
recorded for it. Commit recordings made with `record`, or let the Action
record on the base branch.

### The check failed, but nothing changed

With `--fail-on changed`, an upgrade that could not be verified (the check
itself failed, or every call was skipped) also fails the job. The warning
explains why. Use the default `--fail-on breaking` to fail only on breaking
changes.

## Still stuck?

Open an issue with the command you ran, the output with `--debug`, your Node
version and, if you can, the JSON report (`--format json --calls`).
Recordings can contain your data; look at them before you attach them.
