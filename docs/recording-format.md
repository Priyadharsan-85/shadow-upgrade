# Recording format (v1)

Recordings are plain files so they can be inspected, committed, and produced by
other tools.

```text
.shadow/
  recordings/
    easydate@2.0.0/
      12345-mf3k2p-a1b2c3.jsonl       one call record per line
      12345-mf3k2p-a1b2c3.meta.json   session metadata
    @scope+pkg@1.0.0/                 scoped names use "+" instead of "/"
```

## Call record

```json
{
  "v": 1,
  "id": 3,
  "session": "12345-mf3k2p-a1b2c3",
  "pkg": "easydate",
  "version": "2.0.0",
  "target": { "kind": "result", "parent": 2, "path": ["format"] },
  "construct": false,
  "async": false,
  "args": [],
  "outcome": { "kind": "return", "value": "07/12/2026" },
  "replayable": true,
  "exact": true,
  "callsite": "src/tracking.js:2",
  "time": 1796083200000
}
```

| Field | Meaning |
| --- | --- |
| `v` | Recording format version: `1` |
| `id` | Increases in call order within a session |
| `session` | The recording session (one per recorded process); matches the file name |
| `pkg` | Package name, e.g. `dayjs` or `@scope/name` |
| `version` | Installed version of the package when the call was recorded |
| `target` | `export`: `require(module)` followed by `path`. `result`: the object returned by call `parent`, followed by `path` |
| `args` | Encoded arguments (see below) |
| `construct` | `true` when the function was called with `new` |
| `async` | `true` when the call returned a promise the recorder waited for; `outcome` is how it settled |
| `outcome` | `return` (value), `throw` (error), `handle` (a library object, with class name and an informational `snapshot`) or `skipped` |
| `replayable` | `false` when the call cannot be replayed faithfully (a promise argument that had not settled when the call finished, a function nested more than three levels inside an argument, a callback called more than 1000 times, returning a function, or returning a promise the library did not wait for) |
| `reason` | Present when `replayable` is `false`: why, for people |
| `exact` | `false` when arguments were redacted or truncated |
| `callsite` | First stack frame in application code, relative to the working folder |
| `time` | When the call was made, in epoch milliseconds |
| `read` | Present and `true` when the app *read* a value instead of calling a function (see below) |
| `callbacks` | Present when an argument is a callback (see below) |
| `laterCallbacks` | Present when callbacks registered by earlier calls were called during this one (see below) |

### Callbacks

A function the app passes directly as an argument, like the `fn` in
`sortBy(orders, fn)`, is stored as `{ "$t": "callback", "id": n }`. Entry `n`
of `callbacks` lists every time the library called it while the call was
running: the arguments it passed (encoded with small limits, because they only
identify the question) and what the callback returned or threw:

```json
"args": [{ "$t": "array", "v": [ ... ] }, { "$t": "callback", "id": 0 }],
"callbacks": [
  {
    "calls": [
      { "args": [{ "$t": "object", "v": { "id": "b", "at": 1796169600000 } }], "outcome": { "kind": "return", "value": 1796169600000 } },
      { "args": [{ "$t": "object", "v": { "id": "a", "at": 1796083200000 } }], "outcome": { "kind": "return", "value": 1796083200000 } }
    ]
  }
]
```

An invocation with `"async": true` returned a promise; its `outcome` is how
that promise settled (`return` for the resolved value, `throw` for the
rejection). If the call finished before such a promise settled, the call is
not replayable.

Replay passes a stand-in that gives the library the recorded answer for the
same arguments, as a promise settled the same way for `async` invocations. When the version under test asks something that was never
recorded, the call is skipped as "not replayed". A function directly inside a
plain object or array argument, up to three levels down (`{ key: fn }`,
`[step1, step2]`, `{ hooks: { onDay: fn } }`), is a callback too, so
`{ "$t": "callback", "id": 0 }` can appear inside an argument; deeper functions
are not replayable.

Many libraries store a callback and call it later: `marked.use({ renderer })`
keeps the renderer and `marked.parse()` calls it. Those answers are logged in
the later call's `laterCallbacks`, one entry per registered callback it used:

```json
"laterCallbacks": [
  { "record": 3, "callback": 0, "calls": [{ "args": ["# Title"], "outcome": { "kind": "return", "value": "<h1>Title</h1>" } }] }
]
```

`record` is the id of the call that registered it (in the same session) and
`callback` its index in that call's `callbacks`; `calls` is as above. Replay
answers a registered callback from the `laterCallbacks` of the call being
replayed, and from its own `callbacks` otherwise. Only calls made while the
later call runs synchronously are logged; an async call that calls a registered
callback after awaiting is not covered.

### Property reads

When the app reads a non-function value from the exports, such as
`easydate.DEFAULT_FORMAT` or `easydate.defaults.locale`, the record has
`"read": true`, an `export` target whose `path` ends at the property, no
`args`, and the value as a `return` outcome:

```json
{
  "v": 1,
  "id": 7,
  "session": "12345-mf3k2p-a1b2c3",
  "pkg": "easydate",
  "version": "2.0.0",
  "target": { "kind": "export", "module": "easydate", "path": ["DEFAULT_FORMAT"] },
  "read": true,
  "construct": false,
  "async": false,
  "args": [],
  "outcome": { "kind": "return", "value": "DD/MM/YYYY" },
  "replayable": true,
  "exact": true,
  "callsite": "src/settings.js:4",
  "time": 1796083200000
}
```

A property of a library object returned earlier, such as `date.weekday`, is
recorded the same way with a `result` target:
`{ "kind": "result", "parent": 3, "path": ["weekday"] }`. When that value is
itself a library object, the outcome is a `handle`, and later calls on it refer
to this record as their `parent`.

Missing properties (`undefined`) and the module-interop probes `__esModule` and
`then` are not recorded. A value read through a sensitive name anywhere on the
path, like `settings.password`, is stored as `redacted`. shadow-upgrade 0.2.0
and older do not know `read`: they replay the record as a call, which throws
"not a function" instead of returning the recorded value, so the record is
classified as unstable and ignored, never reported as a change.

## Encoded values

JSON `null`, booleans, finite numbers and strings are stored as-is. Everything
else is an object with a `$t` tag:

| Tag | Example |
| --- | --- |
| `undefined` | `{ "$t": "undefined" }` |
| `number` | `{ "$t": "number", "v": "NaN" }` (also `Infinity`, `-Infinity`, `-0`) |
| `bigint` | `{ "$t": "bigint", "v": "10" }` |
| `symbol` | `{ "$t": "symbol", "v": "id" }`: the description; replay passes a new symbol with it |
| `date` | `{ "$t": "date", "v": 0 }` (`null` for an invalid date) |
| `regexp` | `{ "$t": "regexp", "source": "a+", "flags": "g" }` |
| `error` | `{ "$t": "error", "name": "TypeError", "message": "...", "code": "E_X" }` |
| `array` | `{ "$t": "array", "v": [ ... ] }` |
| `object` | `{ "$t": "object", "v": { ... }, "cls": "Point" }` (`cls` only for class instances) |
| `map` / `set` | `{ "$t": "map", "v": [[k, v]] }`, `{ "$t": "set", "v": [ ... ] }` |
| `bytes` | `{ "$t": "bytes", "cls": "Buffer", "v": "<base64>" }` |
| `live` | `{ "$t": "live", "id": 2 }`: the library object returned by call 2 |
| `cycle` | `{ "$t": "cycle", "up": 1 }`: reference to an enclosing container |
| `callback` | `{ "$t": "callback", "id": 0 }`: a function the app passed as an argument; its answers are in `callbacks[0]` |
| `promise` | A promise argument. `settled` (`{ "kind": "return", "value": ... }` or `{ "kind": "throw", "error": ... }`) is how it settled while the call ran; replay passes a promise that settles the same way. Without `settled` the call is not replayable |
| `function` | Cannot be rebuilt; the call is not replayable |
| `redacted`, `accessor`, `truncated` | Data intentionally not stored |

## Session metadata

```json
{
  "v": 1,
  "session": "12345-mf3k2p-a1b2c3",
  "pkg": "easydate",
  "version": "2.0.0",
  "node": "v24.18.0",
  "platform": "linux",
  "timeZone": "Asia/Kolkata",
  "locale": "en-IN",
  "startedAt": 1796083200000,
  "redaction": { "enabled": true, "extraKeys": [] }
}
```

| Field | Meaning |
| --- | --- |
| `v` | Recording format version: `1` |
| `session` | The session the records next to it belong to |
| `pkg`, `version` | The package and version recorded |
| `node`, `platform` | `process.version` and `process.platform` of the recorded process |
| `timeZone`, `locale` | The time zone and locale of the recorded process |
| `startedAt` | When the session started, in epoch milliseconds |
| `redaction` | Optional: `enabled`, and the `extraKeys` redacted besides the built-in ones |
| `sample` | Optional: the share of top-level calls recorded, when recorded with `--sample` |

Replay uses `timeZone` as `TZ` and applies the same redaction to results, so
recorded and replayed values are comparable.

Sampling is decided at the first call of a chain, so every recorded call on a
returned object has its parent in the same file.

## Stability

The recording format follows [semantic versioning](https://semver.org)
together with the package, so recordings committed today keep working:

- **Every 1.x release reads v1 recordings.** The name, type and meaning of each
  field and value tag on this page do not change while `v` is `1`.
- **New optional fields and value tags can appear in a minor release.** An
  older shadow-upgrade that meets a value it does not know treats the call as
  unstable or not replayed; it never reports a change because of it (the same
  rule that made `read` safe to add in 0.3.0).
- **A change that older versions would misread raises `v`** and is released as
  a new major version. A shadow-upgrade that finds records with a higher `v`
  ignores them and says to upgrade, instead of guessing.
- Text meant for people (`reason`) can be reworded in any release.

The [JSON report](json-report.md#stability) follows the same rules with its
own `schemaVersion`.
