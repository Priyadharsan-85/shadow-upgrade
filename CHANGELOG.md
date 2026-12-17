# Changelog

## 1.0.4 (2026-12-17)

- The Markdown report (and so the pull request comment) ends with a **"Wrong
  result? Tell us"** link to a short form: what was checked, whether it
  recorded, and whether the verdict was right. The README links it too. (#189)

## 1.0.3 (2026-12-17)

- The upgrade study records **Jest projects whose config is a `jest.config`
  file**: a setup step adds `shadow-upgrade/jest` to it through a wrapper, and
  `study-find` uses it. 5 of the 16 study projects that recorded nothing were
  such projects. (#181)
- The upgrade study **copies shadow-upgrade into each project** instead of
  linking it. Jest followed the link outside `node_modules` and ran the
  project's Babel transform on shadow-upgrade's own files, so the Jest setup
  file failed to load and nothing was recorded (seen with jest-expo). A normal
  install was not affected. (#183)
- The study results cover 33 upgrades, with habitflow-mobile (jest-expo), now
  recorded. (#185)

## 1.0.2 (2026-12-16)

- Random **UUIDs are no longer taken for card numbers** and redacted. About
  1 in 450 had 13 or more digits around its dashes that pass the Luhn checksum;
  redacted on one version only, the call was reported as a breaking change
  (49 of 17,708 `uuid.v4()` calls in one project of the upgrade study). A card
  number now has to stand on its own and be grouped as cards are written.
  (#173)
- When the new version calls a **callback with other arguments**, the report
  names the argument that differs from the closest recorded one, for example
  `` `args[0].raw` changed: "# One\n\n" → "# One" ``, instead of showing the
  whole argument. Found by the upgrade study, where marked 18 changed only a
  token's `raw` field, which the project's renderer never read. Two long
  strings that start the same are previewed from where they differ. (#175)
- The study results cover 32 real upgrades (46,208 calls compared), with the
  first real break: js-yaml 3 → 5 in a project that calls `safeLoad`, caught as
  breaking. Two false alarms it found are fixed (#173, #175). (#177)
- `study-find --major` keeps only bumps that cross a major version, and
  `--unmerged` searches Dependabot pull requests closed without merging: upgrades
  more likely to break. (#171)

## 1.0.1 (2026-12-16)

- The upgrade study installs **pnpm and yarn projects** with their own
  lockfile (`pnpm install --frozen-lockfile`, `yarn install` with a frozen
  lockfile), and the study container has both through corepack. Before, `npm ci`
  refused every project without a package-lock.json. An install failure now
  keeps npm's first error lines, which say why. (#165)
- The study results cover 24 real upgrades: 5,953 calls compared, none changed.
  (#167)

## 1.0.0 (2026-12-13)

shadow-upgrade is stable. From this release on, commands, command-line flags
and the GitHub Action's inputs and outputs follow semver, as the recording
format and the JSON report already did: removing or changing one needs a new
major version. The wording of the text and Markdown reports can still improve
in any release; scripts should read the JSON report. The GitHub Action moves to
the `v1` tag; `v0` stays at 0.15.0.

- **The upgrade study has results.** It replayed 21 real Dependabot and
  Renovate upgrades from open-source projects (`marked`, `date-fns`, `dayjs`,
  `luxon`, `semver`, `yaml`, `js-yaml`): 4,875 calls compared, none changed,
  and no false changes reported. The table, and why 13 other projects could
  not be recorded, are in [docs/study.md](docs/study.md). (#161)
- The text summary and the Markdown report count **minor differences** apart
  from changes: `changed` now counts only real changes, followed by
  `· minor N` (a Minor column in Markdown) when there are any. Before, an
  upgrade with only `info` differences showed them as changed. (#159)
- The study tooling: `study-collect --resume` continues a run that stopped
  partway (#151); the results list the projects that could not be recorded and
  why (#149) and count minor differences apart (#153); `study-find` waits out
  GitHub's rate limit (#147) and saves its candidates after each package (#157).

## 0.15.0 (2026-12-12)

- Call sites in files **Vitest** transforms (TypeScript, ES modules) now point at
  the source line, not the transformed one: the recorder passes the frame it
  picked through the `Error.prepareStackTrace` Vitest installs, which applies its
  source maps. The same works with source-map-support. Under Jest, lines in
  Babel-transformed files can still be off. (#130)
- The Jest setup file loads under **Jest 26 and 27** (and Create React App,
  which ships Jest 26): they ignore package.json `exports`, so
  `shadow-upgrade/jest` was not found. A `jest.js` at the package root now
  loads it. Found by the upgrade study. CI records a Jest 26 project. (#134)
- The Jest setup file works when shadow-upgrade is a **symlink** in
  `node_modules` (pnpm, `npm link`). Before, every test file failed with
  "Cannot find module", because Jest resolved the package from the setup file's
  real location. Found by the upgrade study. (#137)
- Tests run with **Jest in ES module mode** (`--experimental-vm-modules`) are
  recorded: the setup file now registers `jest.unstable_mockModule` next to
  `jest.mock`, so `import` gets the recording proxy too. Found by the upgrade
  study, where a project run this way recorded nothing. CI records one. (#132)
- `doctor` warns when `npm test` runs Jest older than 27 in ES module mode,
  where imports cannot be recorded. (#142)
- `doctor` and `record` recognise **Create React App**'s `react-scripts test`
  as Jest, and count the setup file in `src/setupTests`, where CRA keeps its Jest
  setup. The hint says to add `import 'shadow-upgrade/jest';` there. (#140)

## 0.14.0 (2026-12-09)

- Tests run with **Vitest** are recorded, including ES module and TypeScript app
  code: its module runner imports dependencies by file path from its own files,
  which the recorder now recognises as the package and as application code.
  Found by the upgrade study, where Vitest projects recorded nothing. CI records a
  real Vitest project and checks an upgrade. Call sites in files Vitest transforms
  can point a few lines off. (#110)
- Tests run with **Jest** are recorded: add
  `"setupFilesAfterEnv": ["shadow-upgrade/jest"]` to the Jest config. Jest loads
  modules without Node's loader, so the setup file replaces each recorded package
  in Jest's registry with its recording proxy; it does nothing when not recording.
  `doctor` and `record` say when a script runs Jest without it. Found by the
  upgrade study, where Jest projects recorded nothing. CI records a real Jest
  project and checks an upgrade. (#110)

- Callbacks that a library stores and calls later, such as plugins and hooks
  (`marked.use({ renderer })`, then `marked.parse()`), are recorded and replayed.
  Their answers are logged in the later call's new `laterCallbacks` field, and
  replay answers from there. Before, every later call was "not replayed": in the
  upgrade study, one project went from 162 calls compared and 102 not replayed to
  264 compared and none skipped. (#122)

## 0.13.1 (2026-12-09)

- Fixed: when nothing was recorded, `record` named every package.json script that
  replaces `NODE_OPTIONS`, even ones the recorded command never runs. It now names
  only the scripts the command runs (with their `pre`/`post` scripts and the
  scripts they call with `npm run`). Found by the upgrade study. (#117)
- Fixed: a package that was loaded but never called made `record` print
  `0 calls … in 0 session(s)` instead of "no calls were recorded" with its hints, and
  the study counted such a project as recorded. The study's results now list why
  calls were not compared, per upgrade, and `docs/study.md` shows how to keep the
  recordings. Found by the first run of the study. (#119)

## 0.13.0 (2026-12-08)

- **Breaking:** `check`, `review` and `analyze()` refuse to replay on a Node without
  the stable permission model (before 22.13 / 23.5, for example Node 20),
  instead of replaying other code unconfined with a warning. Pass `--no-sandbox`
  (`sandbox: false`) to replay without the sandbox anyway. Recording still works
  on Node 20, so an app that cannot upgrade can be recorded there and checked on a
  newer Node. (#108)

## 0.12.1 (2026-12-07)

- The same changes as 0.12.0, which was released on GitHub but could not be
  published to npm: npm no longer accepts the long-lived token the release used.
  Releases are now published with npm's trusted publishing only, with no token
  stored anywhere. (#112)

## 0.12.0 (2026-12-06)

- In GitHub Actions, `check` and `review` annotate the lines of your code that
  make each changed call: an error for a breaking change, a warning for the
  others, at most ten per run, linked from the run summary. Workflow messages are
  now escaped as GitHub requires, including the "was not verified" warning. (#100)
- The upgrade study records its projects automatically: list them in
  `study/projects.json` (repository, the commit before the upgrade, package,
  new version, test command) and run the container in `study/Dockerfile`, or
  `scripts/study-collect.js` in a throwaway VM. CI builds the container and runs
  it on a sample project. See [docs/study.md](docs/study.md). (#102)
- `doctor` warns when a package.json script sets `NODE_OPTIONS` without keeping
  the existing value, which would replace the recorder's preload so nothing is
  recorded, and shows how to keep it. (#104)
- When nothing was recorded, `record` names the package.json scripts that
  replace `NODE_OPTIONS`, before the general hint. (#106)

## 0.11.1 (2026-12-03)

- `doctor` warns when the running Node version is past its end of life (Node
  20 since 2026-04-30) and names the long-term releases still supported. (#93)
- `doctor` warns when a package's recordings are of a different version than
  the one installed, which would make checks start from a version the project
  no longer runs. (#95)
- `doctor --json` prints the checks for scripts (`ready` and each check's
  `status` and `message`, documented in docs/json-report.md), with the same exit
  code. (#97)

## 0.11.0 (2026-12-03)

- `record` ends by suggesting the `check` command for what it recorded. The
  fields of `stats --json` are documented next to the JSON report, and the
  package exports `listSessions`, `parsePackageSpec` and `compareVersions`.
- The pull request comment's footer names the shadow-upgrade version that
  wrote it.
- Releases are refused when `CHANGELOG.md` has no dated section for the
  version (`npm run check:changelog`), and CI runs the quickcart demo exactly as
  its README describes, with new `npm run shadow:*` scripts.
- `stats` shows when each version was last recorded (`lastRecordedAt` in
  `--json`), and `check --recorded` with a version that was never recorded
  lists the versions that were.
- `clean --keep-latest` keeps only the newest recorded version of each
  package, `clean --older-than <days>` deletes sessions recorded before then
  (for servers that record for weeks), and `clean --dry-run` lists what would
  be deleted.
- Fixed: recorded versions were listed in text order, so `2.0.0` came before
  `2.0.0-rc.1`; they now follow semver. Changelog ranges also compare
  prereleases with hyphens (`1.0.0-rc-1`) and versions with build metadata
  correctly.
- Reports say why calls were not compared: each reason for unstable and not
  replayed calls with its count, under the totals in the terminal and in a
  collapsed section of the pull request comment (`reasons` in JSON). (#70)
- `record --debug` says when a tracked package is loaded only by another
  package, and that `--include-dependencies` records it: the most common reason
  for an empty recording. (#72)
- Recording is about twice as fast: call sites are read from V8's structured
  stack frames with a per-file cache, instead of formatting and parsing the
  stack as text. See [docs/performance.md](docs/performance.md). (#75)
- `record` fails with a clear message before running your command when the
  recordings folder cannot be written. A folder that becomes unwritable while
  recording (a full disk) gives one warning instead of one every two seconds,
  and the application keeps running. (#78)
- A guide to [recording real traffic](docs/production.md), with every
  `SHADOW_*` variable for preloading with `NODE_OPTIONS`, and a Status section
  in the README saying what is ready before 1.0 (#80). (#81)
- Records written in a newer recording format are no longer counted as lines
  that could not be read: `check` says which format they use and that
  shadow-upgrade needs upgrading to read them, and stops with that message
  when no record can be read.
- The JSON report starts with `schemaVersion` (1) and the shadow-upgrade
  version that wrote it, in `check` and `review`. Every field is documented in
  [docs/json-report.md](docs/json-report.md), and the recording format and the
  report now say what stays stable under semver: fields can be added, and
  removing or changing one needs a new major version (#80).
- `stats <package>` lists one package's recorded versions, and `stats --json`
  prints the list for scripts. `clean <package>` and `clean <package>@<version>`
  delete only those recordings, for after an upgrade is merged.
- `check --json-output <file>` and `review --json-output <file>` write the JSON
  report as well as the report in `--format`, and the GitHub Action exposes it as the `json-report` output, so later
  steps can act on the verdicts (label a pull request, post to chat) without
  replaying again.
- Fixed: a report longer than GitHub allows for a comment (65,536 characters)
  made the Action post nothing. Markdown reports now shorten themselves to fit,
  with fewer details and then one line per upgrade, and say so at the top. (#85)
- `shadow-upgrade doctor` checks that a project and its Node can record and
  replay: the Node version (import recording, the replay sandbox), package.json
  and its lockfile, the recordings folder, recordings of packages that are no
  longer dependencies, and git for `review`. It exits with 1 when something
  would stop shadow-upgrade from working. (#88)
- The GitHub Action keeps the full report in the job summary when the pull
  request comment had to be shortened (`review --summary-output <file>`), and
  the comment says where to find it. (#90)

## 0.10.2 (2026-12-01)

- Fixed: a date computed from an argument (`add(today, 1)`) could still be hidden
  as time noise when it was close to now. Values the old version gives that were
  also in the recorded result now count as data. (#65)

## 0.10.1 (2026-12-01)

- Fixed: reordered or swapped timestamps close to today (for example sorting
  today's orders) were hidden as time noise. Values passed in as arguments, and
  values that only moved, now always count as a change. (#62)

## 0.10.0 (2026-12-01)

- Values the app reads from objects a library returned (`date.weekday`,
  `parse(url).searchParams`) are recorded and replayed, so a changed field is
  reported (`easydate().weekday` changed: 0 → 7) even when no method is called
  on the object. (#53)
- Callbacks nested up to three levels inside options (`{ hooks: { onDay: fn } }`,
  `{ steps: [f, g] }`) are replayed, not only those directly inside. (#55)
- A [troubleshooting guide](docs/troubleshooting.md), organised by the
  messages the CLI prints. `record` links to it when nothing was recorded. (#57)
- `scripts/study.js` checks a list of recorded upgrades and writes a results
  table, the first step of the roadmap study. See [docs/study.md](docs/study.md).
  (#59)

## 0.9.0 (2026-11-30)

- Async callbacks (`filterDays(..., async (day) => ...)`, `pMap(items, async fn)`)
  are recorded and replayed: the stand-in answers with a promise that settles
  as the recorded one did. Calls with them used to be skipped. (#48)
- Promise arguments (`formatLater(loadDate())`) are recorded with how they
  settled and replayed as a promise that settles the same way, instead of
  being skipped. (#50)

## 0.8.0 (2026-11-30)

- Functions inside an options object or array (`sortBy(list, { key: fn })`,
  `pipe(x, [f, g])`) are recorded and replayed as callbacks, so these calls are
  compared instead of skipped. The app's own object is never changed. (#42)
- `review` checks the dependencies of every workspace package (npm, yarn and
  pnpm workspaces), resolved from the root lockfile, and says which workspace
  each upgrade is in. (#43)

## 0.7.0 (2026-11-30)

- `--format json --calls` lists, for every call, the call as text and what it
  returned or threw on the old version (`before`) and the new one (`after`),
  so any verdict can be checked by eye. (#36)
- When the new version calls one of your callbacks with arguments the old one
  never used, the call is reported as changed ("calls the callback with …")
  instead of quietly counted as "not replayed". (#37)

## 0.6.0 (2026-11-30)

- `--explain` on `check` and `review` asks a model running on your machine
  (Ollama) for a one-line guess at what each change means, from the report and
  the package's changelog. Off by default; only `localhost` addresses are
  accepted, and source code is never sent. The answer is labelled as a guess
  and shown only as code in pull request comments. (#13)

## 0.5.0 (2026-11-29)

- Reports quote the new version's own changelog: each change is shown with
  the changelog lines that mention it, and the Markdown report includes the
  entries between the two versions in a collapsed block. Only the installed
  files are read. Changelog text is shown only as code in pull request
  comments, and terminal escape codes are stripped. (#13)

## 0.4.0 (2026-11-29)

- Packages loaded with `import` are recorded too, on Node 22.15+ / 23.5+:
  both CommonJS packages imported from ES module code and ESM-only packages,
  with their default and named function exports. Replaying an ES module
  package needs Node 22.12+; on older Node such calls are skipped with the
  reason. (#7)

## 0.3.0 (2026-11-29)

- Replay runs under Node's permission model on Node 22.13+ / 23.5+: replayed
  code can read only itself and shadow-upgrade, and cannot write files, start
  processes or load native addons. Blocked calls count as "not replayed". On
  older Node the report warns that replay was not confined. `--no-sandbox`
  turns it off for `check` and `review`. (#11)
- Calls that take a callback, like `sortBy(list, fn)` or `_.map(list, fn)`,
  are replayed instead of skipped: the recorder logs what the library asked
  the callback and what it answered, and replay answers the same way. If the
  new version asks something new, the call is skipped rather than guessed.
  (#9)
- Values the app reads from a package's exports (`lib.VERSION`,
  `lib.defaults.format`) are recorded and compared too, so a changed
  constant is reported even when no call that uses it changed. Secrets read
  through a sensitive name, like `settings.password`, are redacted. (#10)
- `record --sample <rate>` (for example `0.05` or `5%`) records only a share
  of call chains, for long runs against real traffic. The decision is made at
  the first call of a chain, so recorded chains are always complete. (#12)
- The source maps in the npm package now embed their TypeScript sources, so
  stack traces with `--enable-source-maps` point to real code. (#20)
- Releases build before publishing and check the packed tarball first
  (`npm run check:package`): entry points present, nothing private
  included, and the installed CLI runs. CI runs the same check. (#21)
- `review` and the GitHub Action read exact versions from `pnpm-lock.yaml`
  (v5 to v9) and `yarn.lock` (classic and Berry), as well as
  `npm-shrinkwrap.json`. Before this, yarn and pnpm projects fell back to the
  ranges in `package.json`, so upgrades that only changed the lockfile were
  missed. (#8)

## 0.2.0 (2026-11-28)

- An upgrade that could not be verified (verdict `unknown`, or a `review`
  check that failed to run) now prints a warning, shown as a workflow
  annotation in GitHub Actions, and fails with `--fail-on changed`. Before
  this, it passed silently. (#4)
- CI runs the GitHub Action end to end on a real upgrade (`ms` 2.0.0 → 2.1.3). (#6)
- Published to npm: `npm install --save-dev shadow-upgrade`. Releases are
  published by a workflow with npm provenance, and the `v0` tag for Action
  users moves automatically. (#5)

## 0.1.0 (2026-11-28)

First version.

- `record`: preload hook that records calls into chosen packages, including
  chains of calls on returned objects, async results and thrown errors, with
  secret redaction
- `check`: replays recorded calls on the recorded and target versions in
  isolated sandboxes, ignores unstable calls, and reports grouped changes with
  severities, callsites and examples
- `review`: checks every upgraded dependency between two git revisions
- `stats` and `clean`
- Text, Markdown and JSON reports
- GitHub Action for Dependabot and Renovate pull requests
- Programmatic API
- Runnable demo app in `examples/quickcart`
