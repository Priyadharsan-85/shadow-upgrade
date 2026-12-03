# JSON report (schema version 1)

`check --format json` (and `review --format json`, once per upgrade) writes a
report that scripts and dashboards can read. This page lists every field.
What may change between releases is described under [Stability](#stability).

```bash
npx shadow-upgrade check easydate --to 3.0.0 --format json --output report.json
npx shadow-upgrade check easydate --to 3.0.0 --format json --calls --output calls.json
# a Markdown report for people and a JSON one for scripts, from one replay
npx shadow-upgrade check easydate --to 3.0.0 --format markdown --output report.md --json-output report.json
```

## Example

Shortened from a real run on the test fixtures:

```json
{
  "schemaVersion": 1,
  "tool": { "name": "shadow-upgrade", "version": "0.10.2" },
  "pkg": "easydate",
  "recordedVersion": "2.0.0",
  "from": { "version": "2.0.0", "source": "2.0.0" },
  "to": { "version": "3.0.0", "source": "3.0.0" },
  "verdict": "breaking",
  "totals": { "recorded": 4, "compared": 3, "same": 1, "changed": 2, "minor": 0, "noise": 0, "unstable": 1, "skipped": 0, "unreachable": 0 },
  "groups": [
    {
      "label": "easydate.parse()",
      "severity": "breaking",
      "summary": "Used to return a value; now throws an error.",
      "calls": 1,
      "callsites": [{ "site": "src/import.js:8", "calls": 1 }],
      "examples": [
        {
          "callsite": "src/import.js:8",
          "args": "\"not a date\"",
          "call": "easydate.parse(\"not a date\")",
          "before": "Invalid Date",
          "after": "throws RangeError: Invalid date: not a date"
        }
      ],
      "diffs": [{ "path": "$", "kind": "outcome", "severity": "breaking", "before": "return", "after": "throw" }],
      "related": [{ "version": "3.0.0", "line": "`parse()` throws a `RangeError` for text that is not a date, instead of returning an invalid date." }]
    }
  ],
  "warnings": [],
  "changelog": { "file": "CHANGELOG.md", "entries": [{ "version": "3.0.0", "text": "### Changed\n\n- ..." }] },
  "reasons": [{ "status": "unstable", "reason": "gives a different result on every run (time, randomness or shared state)", "calls": 1 }],
  "generatedAt": "2026-12-03T08:41:47.809Z",
  "durationMs": 39
}
```

## Top level

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | number | Shape of this report. `1` for every release that writes this page's fields |
| `tool` | object | `{ "name": "shadow-upgrade", "version": "<x.y.z>" }`: what wrote the report |
| `pkg` | string | Package checked, e.g. `dayjs` or `@scope/name` |
| `recordedVersion` | string | Version the calls were recorded on |
| `from` | object | Baseline replayed: `version` installed, and `source` as given (`2.0.0`, `^2`, a folder) |
| `to` | object | Version under test, same fields as `from` |
| `verdict` | string | `breaking`, `review` (something changed), `safe` (nothing changed) or `unknown` (nothing could be compared) |
| `totals` | object | Calls by status (below) |
| `groups` | array | Changes found, one per function or value and kind of change, breaking first |
| `warnings` | string[] | Things that make the result less certain (no sandbox, baseline differs from the recording, unreadable lines) |
| `changelog` | object, optional | What the package's changelog says between the two versions, when it ships one and something changed |
| `reasons` | array, optional | Why calls were not compared, most common first |
| `generatedAt` | string | ISO 8601 time the report was made |
| `durationMs` | number | How long the check took |
| `calls` | array, only with `--calls` | Every recorded call and what happened to it |

## `totals`

| Field | Calls that… |
| --- | --- |
| `recorded` | were loaded from the recordings |
| `compared` | gave a stable answer on the baseline and were replayed on the new version: `same` + `changed` + `minor` + `noise` |
| `same` | behave the same on both versions |
| `changed` | behave differently |
| `minor` | differ only in informational ways (a new property, a library object's internal state) |
| `noise` | differ only in timestamps or random ids |
| `unstable` | gave different answers on two runs of the baseline, so nothing can be concluded |
| `skipped` | could not be replayed (shown as *not replayed* in the terminal) |
| `unreachable` | were not reached on the new version because an earlier call in the same chain changed |

## `groups[]`

| Field | Type | Meaning |
| --- | --- | --- |
| `label` | string | The function or value, e.g. `easydate.format()`, `easydate().add().format()`, `easydate.DEFAULT_FORMAT` |
| `severity` | string | `breaking`, `changed` or `info` |
| `summary` | string | One sentence for people. Wording may change in any release |
| `calls` | number | Calls in this group |
| `callsites` | array | `{ site, calls }`: where the app made them, most calls first |
| `examples` | array | Up to three calls: `args`, `call`, `before`, `after` as display text, and `callsite` when known |
| `diffs` | array | The structured differences of the first example (below) |
| `related` | array, optional | `{ version, line }`: changelog lines that mention this function or value |
| `explanation` | string, optional | A local model's guess, only with `--explain`. Untrusted text |

### `diffs[]`

| Field | Meaning |
| --- | --- |
| `path` | Where in the result: `$` is the whole value, then `.key` and `[index]` |
| `kind` | `outcome` (returned before, throws now, or the reverse), `type`, `changed`, `removed`, `added`, or `callback` (a callback was asked something never recorded) |
| `severity` | `breaking`, `changed` or `info` |
| `before`, `after` | The values at `path`, encoded as in the [recording format](recording-format.md#encoded-values). Missing when there was nothing there |

## `reasons[]`

| Field | Meaning |
| --- | --- |
| `status` | `unstable`, `skipped` or `unreachable` |
| `reason` | Why, for people. Wording may change in any release |
| `calls` | How many calls |

## `calls[]` (with `--calls`)

| Field | Meaning |
| --- | --- |
| `id` | `<session>#<call id>`, unique within the recordings |
| `label` | Same as the group label |
| `call` | The call as text, following chains: `easydate(0).add(2).format()` |
| `status` | One of the `totals` statuses |
| `reason` | Present for `unstable`, `skipped` and `unreachable` |
| `callsite` | Present when known |
| `before`, `after` | What the call did on the baseline and on the new version, as a recording [outcome](recording-format.md#call-record) |
| `diffs` | As in groups; empty when the call behaved the same |

## `review --format json`

`review` writes one object for the whole pull request, to standard output or
`--output`. `--json-output <file>` writes it as well as a report in another
format, which is how the GitHub Action provides its `json-report` output:

| Field | Meaning |
| --- | --- |
| `schemaVersion` | Same as above |
| `tool` | Same as above |
| `changes` | Every upgraded dependency: `{ name, from, to }`, plus `workspaces` (the folders that declare it) in a workspace project |
| `unrecorded` | The upgrades that have no recordings, same fields |
| `results` | One entry per upgrade that has recordings: a report with the fields above, or the upgrade's fields and `error` when the check itself failed |

## `stats --json`

`shadow-upgrade stats --json` (optionally with a package) prints an array with
one entry per recorded version, in package and then semver order:

| Field | Meaning |
| --- | --- |
| `pkg` | Package name |
| `version` | Recorded version |
| `calls` | Calls recorded |
| `replayable` | Calls that can be replayed |
| `sessions` | Recorded processes |
| `lastRecordedAt` | ISO 8601 start time of the most recent session |
| `newer` | Present when some records use a newer recording format, which are not counted |

The same stability rules apply.

## `doctor --json`

`shadow-upgrade doctor --json` prints the same checks as the text output, with
the same exit code (1 when a check failed):

| Field | Meaning |
| --- | --- |
| `ready` | `false` when any check failed |
| `checks[].status` | `ok`, `warn` or `fail` |
| `checks[].message` | What was checked, or what to fix |

The messages are for people and may be reworded; scripts should rely on
`ready` and `status`. The same stability rules apply to the field names.

## Stability

The report follows [semantic versioning](https://semver.org) together with the
package:

- **Never changes within schema version 1:** the name, type and meaning of
  every field on this page, and the set of values of `verdict`, `severity`,
  `status` and `kind`.
- **Can appear in any release:** new optional fields, and new entries in
  `warnings` and `reasons`. Ignore fields you do not know.
- **Text for people** (`summary`, `reason`, `warnings`, example text) can be
  reworded in any release. Do not match on it.
- Removing or renaming a field, or adding a value to one of the enumerations
  above, raises `schemaVersion` and is released as a new major version of
  shadow-upgrade.
