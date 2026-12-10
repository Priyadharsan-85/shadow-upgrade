# How shadow-upgrade works

This document is for contributors and curious users. It follows one call from
the moment your app makes it to the line in the report.

![Record, replay, compare, report](images/how-it-works.svg)

## 1. Recording

`shadow-upgrade record -- <command>` starts your command with
`NODE_OPTIONS=--require <dist/recorder/register.js>` and three environment
variables: `SHADOW_PACKAGES`, `SHADOW_DIR` and optional limits.

[`register.ts`](../src/recorder/register.ts) patches Node's `Module._load`. When
application code (not another package in `node_modules`) requires a tracked
package, it receives a proxy created by the [`Recorder`](../src/recorder/wrap.ts)
instead of the real exports.

### `import`

On Node 22.15+ / 23.5+, `register.ts` also installs synchronous module hooks
(`module.registerHooks`). When application code imports a tracked package, the
`resolve` hook loads the package with `require()` (which also loads ES modules,
so there is still one instance) and points the import at a generated module:

```js
const recorded = globalThis[Symbol.for('shadow-upgrade.esm')](0);
const v0 = recorded["default"]; export { v0 as "default" };
const v1 = recorded["words"];   export { v1 as "words" };
```

Its exports are the same recording proxies `require()` gets: the default
export (path `[]`, so `slug('x')` is labelled `tinyslug()`), and each named
function or namespace. Named constants (`import { VERSION }`) are bound once
at import time, so there is no later read to record; they are passed through.
`require()` calls skip these hooks, so nothing is recorded twice. At replay, the
worker loads the package with `require()` and calls the namespace's default
export for an empty path.

Test runners can load packages differently. Vitest's module runner imports a
dependency by its file path (`/app/node_modules/easydate/index.js`), from its
own files in node_modules. The hook treats a path inside
`node_modules/<tracked package>/` as that package (recorded as `easydate`, or
`easydate/<file>` for a file other than the main entry), and an import made by
the runner's loader (`vite-node`, `vitest`, `@vitest/*`) as one from
application code. For files Vitest transforms (ES modules, TypeScript), the
call site is mapped back to the source line: Vitest installs an
`Error.prepareStackTrace` that applies its source maps, and the recorder passes
the one application frame it picked through it. The same works with
source-map-support or any tool that installs such a function.

### Jest

Jest runs tests with its own module registry and never calls Node's
`Module._load`, so the preload never sees what tests load. The setup file
[`jest.ts`](../src/jest.ts) (`setupFilesAfterEnv: ["shadow-upgrade/jest"]`)
runs in every test file: when `record` set `SHADOW_PACKAGES`, it calls
`jest.mock(name, factory)` for each recorded package, and the factory wraps
`jest.requireActual(name)` with the same `Recorder` the preload uses
([`session.ts`](../src/recorder/session.ts)). The recording is written in an
`afterAll` hook, because each test file has its own registry. When Jest runs ES modules (`--experimental-vm-modules`),
`import` does not go through `jest.mock`, so the setup file also registers
`jest.unstable_mockModule`: a module namespace whose default export is the same
proxy and whose functions come from it. Plain values (`VERSION`) are exported
as they are, like named constants under Node's own loader. Without
`SHADOW_PACKAGES` it does nothing. Because `jest.mock` replaces a module for
every importer, calls a dependency makes are recorded too. Jest 26 and 27
ignore `exports` and load the package's root `jest.js` instead; their module
registry cannot load the `node:` built-ins the recorder uses, so that file loads
the setup with Node's own `require` and passes in the test file's `jest` and
`afterAll`. Jest applies source maps to stack traces outside the test's realm,
so call sites in files Babel transforms keep the transformed line and can be a
few lines off.

### What a proxy does

| Access | Behaviour |
| --- | --- |
| `lib.fn(...)` | Recorded as target `{ kind: 'export', module, path: ['fn'] }` |
| `lib(...)`, `new lib.Class(...)` | Recorded with `path: []` / `construct: true` |
| `lib.utils.fn(...)` | Plain namespace objects are followed: `path: ['utils', 'fn']` |
| `lib.VERSION`, `lib.defaults.format` | Reading a non-function value is recorded with `read: true` and the value as its outcome; replay reads the same path |
| `date.weekday`, `parse(url).searchParams` | Reading a non-function property of a handle is recorded the same way, with target `{ kind: 'result', parent, path: [prop] }`; a value that is itself a library object comes back as a handle proxy |
| A call returns a class instance or function | The app gets a *handle proxy*; later calls on it are recorded as `{ kind: 'result', parent: <call id>, path: [...] }` |
| A handle is passed back to the library | Encoded as `{ $t: 'live', id }` so replay can pass the same object |
| A call returns a native `Promise` | Recorded when it settles, with `async: true` |

Important details:

- **`this` is always the real object**, never the proxy, so classes with
  `#private` fields keep working.
- **Calls made while the library is running are not recorded** (a depth guard),
  so internal calls and callbacks do not pollute the recording.
- **Identical calls from the same line with identical results are stored once.**
- **Arguments are encoded before the call**, so a library that mutates its
  arguments cannot change the recording.
- **Callbacks are logged, not stored.** A function the app passes as an
  argument reaches the library as a stable Proxy (the same one every time, so
  `on(fn)` / `off(fn)` still match). A function inside a plain options object
  or array, up to three levels down (`sortBy(list, { key: fn })`,
  `{ hooks: { onDay: fn } }`), is handled the same way: for a recorded call the
  library gets copies of the objects on the way to the function, with the
  function replaced by its stand-in (same property attributes, same frozen
  state; objects with getters or over 100 keys are passed as they are), so the
  app's own objects are never changed. While the call runs, each time the library
  calls it is logged in `callbacks`: the arguments and what the app's function
  returned (for a callback that returns a promise, how that promise settled,
  marked `async`). Replay passes a stand-in that answers from that log. If the new
  version asks something that was never recorded, the stand-in throws, and the
  skipped outcome records which callback was asked and with what arguments.
  When the old version answered everything, `classify` turns that into a
  `callback` difference: the call is reported as changed. When the old version
  could not be answered either, nothing is known and the call stays skipped.
- **Registered callbacks are logged where they are used.** A library may keep a
  callback and call it during a later call (`marked.use({ renderer })`, then
  `marked.parse()`). The recorder remembers which call registered each
  callback; when the library calls it while another recorded call runs, the
  answer goes into that call's `laterCallbacks`, and replay answers from there.
  The first run of the upgrade study found this: one project's 102 `parse()`
  calls could not be replayed before, and all 264 of its calls are compared now.

### Encoding values

[`encode.ts`](../src/serialize/encode.ts) turns any value into JSON. JSON
primitives stay as they are; everything else becomes a tagged object such as
`{ "$t": "date", "v": 1796083200000 }`. It handles `undefined`, `NaN`, `-0`,
`bigint`, dates, regexps, errors, maps, sets, typed arrays, cycles and class
instances. It **never runs getters** (they could have side effects) and never
throws.

Each encoding reports three flags:

- `opaque`: contains something that cannot be rebuilt (a function that is not
  a callback). The call is stored with `replayable: false`. A promise argument
  is watched instead: the recorder adds handlers before the library sees it
  and stores how it settled, so replay can pass a promise that settles the
  same way. One still pending when the call finishes makes the call
  unreplayable.
- `redacted`: a secret was removed ([`redact.ts`](../src/redact.ts)).
- `lossy`: truncated, getters skipped, or a class instance flattened.

Redacted or lossy arguments are still replayed, but with `exact: false`: the
recorded result is not used as a reference, because the replayed input is not
exactly the original one.

### Storage

Records are buffered and appended to
`.shadow/recordings/<package>@<version>/<session>.jsonl`, one file per process,
next to a `<session>.meta.json` with Node version, platform, time zone, locale
and redaction settings. See [recording-format.md](recording-format.md).

[`recordings.ts`](../src/recordings.ts) reads them back for `check`, `stats` and
`clean`. Every record carries the format version `v`; records with a higher
`v` than this build knows are counted apart and reported, never guessed at.
Versions are ordered by semver ([`versions.ts`](../src/versions.ts)), so
prereleases come before their release.

## 2. Replaying

[`install.ts`](../src/replay/install.ts) installs a version into its own
sandbox folder with `npm install --ignore-scripts`, or copies a local folder
(`--to-dir`). Exact versions are cached between runs.

[`runner.ts`](../src/replay/runner.ts) starts
[`worker.ts`](../src/replay/worker.ts) as a separate Node process:

- the environment contains only what Node needs (`PATH`, temp folders, locale),
  plus the recorded `TZ`. No secrets, no `NODE_OPTIONS`.
- on Node 22.13+ / 23.5+ it runs with `--permission`: it may read only
  shadow-upgrade, the package under test and its job file, and write only its
  output file. The worker is given real paths (no symlinks), because following
  a symlink such as macOS's `/var` would itself be a blocked read. A call that
  hits the sandbox (`ERR_ACCESS_DENIED`) is skipped, since it would fail the same
  way on every version. `--no-sandbox` turns this off.
- the whole process has a hard timeout, and each async call has its own.
- results are written in batches, so a crash keeps the finished calls.

The worker walks the records in id order. Ids grow in call order inside a
session, so a parent call always runs before the calls made on its result. A
missing function is reported as the `TypeError` your app would get.

## 3. Comparing

[`analyze.ts`](../src/analyze.ts) runs three replays in parallel: **old, old
again, and new**.

For every recorded call:

1. Not replayable → `skipped`.
2. The two old runs disagree → `unstable` (time, randomness, shared state).
3. The call was recorded exactly but the old run gives a different result →
   `unstable` (it depends on setup the replay cannot see, such as a plugin
   registered with a callback).
4. The new run could not reach the call (an earlier call in its chain changed)
   → `unreachable`.
5. Otherwise the old and new results are diffed by
   [`diff.ts`](../src/diff/diff.ts), and remaining time and UUID noise is
   removed by [`noise.ts`](../src/diff/noise.ts): a timestamp within a day of
   now, or a fresh UUID. Values the app passed in as arguments, values that
   only moved (a reordered list), and values the old version gives that were
   also in the recorded result (reproduced at a different moment, like a date
   computed from an argument) are data and always count as a change.

Steps 2 and 3 are why the tool is quiet: it only reports differences it has
shown to be caused by the version change.

Changed calls are grouped by call label (`easydate().add().format()`) and by
the shape of the difference, then sorted by severity and number of calls.

## 4. Reporting

The same report renders as colored text, Markdown for pull request comments
(with a hidden marker so CI can update its own comment), or JSON.
`--json-output` writes the JSON next to another format from the same replay.

The JSON starts with `schemaVersion` and the tool version, and
[`json-report-docs.test.ts`](../test/json-report-docs.test.ts) fails when the
report gains a field that [json-report.md](json-report.md) does not describe,
so the documented shape and the real one cannot drift apart.

### The package's own changelog

When changes are found, [`changelog.ts`](../src/changelog.ts) looks for a
changelog in the new version's installed folder (`CHANGELOG`, `CHANGES`,
`HISTORY`, `RELEASES` or `NEWS`), splits it at version headings, and keeps the
entries after the old version up to the new one. Each change group gets the
lines that mention its member as a whole word: `format` for
`easydate().add().format()`, `DEFAULT_FORMAT` for a read. Nothing is fetched.

The changelog is written by the package's authors, so it is treated as
untrusted text: control characters and bidirectional overrides are removed when
it is read, and the Markdown report only ever shows it as code (a code span or a
fence longer than any backtick run in it), so links, images, HTML and
`@mentions` in a changelog are not rendered in pull request comments.
