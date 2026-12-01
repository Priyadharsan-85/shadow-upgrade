# The upgrade study

The roadmap goal is to replay many real dependency upgrades from open-source
projects and report what shadow-upgrade finds: how often an upgrade that passed
CI still changed behaviour, and how many calls could be compared at all.

This page describes how to run it. `scripts/study.js` does the comparing; the
recording is done separately, project by project, because it runs each
project's own code.

## 1. Record each project

For every project in the study, on the commit **before** its upgrade:

```bash
git clone <project> && cd <project>
git checkout <commit before the Dependabot or Renovate upgrade>
npm ci --ignore-scripts
npx shadow-upgrade record -p <upgraded package> -- npm test
```

This runs the project's tests on your machine. Do it in a disposable
environment (a container or a throwaway VM), not on a machine with secrets.

## 2. Describe the cases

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

## 3. Compare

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
