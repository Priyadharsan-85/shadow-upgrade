# Recording real traffic

Tests rarely call a library with the inputs your users send. Recording a
staging or production server for a while gives `check` and `review` the calls
that matter. This page is about doing that safely.

## Before you start

- **Node 20 or newer** for recording; `import` is recorded on Node 22.15+ /
  23.5+. Replay (in CI) is sandboxed on Node 22.13+ / 23.5+. Node 20 reached
  end of life on 2026-04-30; on a server, prefer a release that still gets
  security fixes. `shadow-upgrade doctor` tells you where yours stands.
- **Record libraries that compute things**: dates, formatting, parsing,
  validation, math, URLs, serialization. Do not list packages that send email,
  charge cards or write to your database: replay would call them again. See
  [SECURITY.md](../SECURITY.md).
- **Recordings contain your data.** Arguments and results are stored as JSON.
  Keys that look sensitive (`password`, `token`, `authorization`, card numbers…)
  are redacted before anything is written; add your own with `--redact-keys`.
  Look at a recording before you share it or commit it.

## Start the server with the recorder

With the CLI wrapping your start command:

```bash
npx shadow-upgrade record -p dayjs,validator --sample 1% -- node server.js
```

Or, where you cannot change the command (containers, process managers), preload
the recorder with `NODE_OPTIONS` and configure it with environment variables:

```bash
NODE_OPTIONS="--require shadow-upgrade/register" \
SHADOW_PACKAGES=dayjs,validator \
SHADOW_SAMPLE=0.01 \
SHADOW_DIR=/var/lib/shadow \
node server.js
```

| Variable | Flag | Default | Meaning |
| --- | --- | --- | --- |
| `SHADOW_PACKAGES` | `-p, --packages` | `dependencies` in package.json (CLI only) | Packages to record; required with `NODE_OPTIONS` |
| `SHADOW_DIR` | `--dir` | `.shadow` | Where recordings are written |
| `SHADOW_SAMPLE` | `--sample` | `1` (everything) | Share of call chains to record, e.g. `0.01` |
| `SHADOW_MAX_CALLS` | `--max-calls` | `20000` | Calls stored per package per process |
| `SHADOW_REDACT_KEYS` | `--redact-keys` | none | Extra sensitive key words, comma-separated |
| `SHADOW_REDACT` | `--no-redact` | on | `off` disables redaction (not recommended) |
| `SHADOW_INCLUDE_DEPENDENCIES` | `--include-dependencies` | off | Also record calls made by other packages |
| `SHADOW_DEBUG` | `--debug` | off | Log what the recorder does to stderr |

## Choose the sample rate

Measured costs are on the [performance page](performance.md). In short, on a
recent laptop: a recorded call adds roughly 25 µs (more for chains of calls on
returned objects), and a call that is not sampled adds 1 to 2 µs.

- Start with `--sample 1%` and a short window (an hour), then check the result
  with `shadow-upgrade stats`.
- Raise the rate only if important calls are missing.
- After `--max-calls` per package per process, calls go straight through
  the proxy; a long-running process stops growing its recording.

Identical calls from the same line with identical results are stored once, so
busy endpoints do not produce huge files.

## What can go wrong, and what happens

| Situation | What happens |
| --- | --- |
| The recordings folder cannot be written (read-only, full disk) | One warning per folder; recording stops for it; your app keeps running |
| A recorded call throws | The error reaches your code exactly as before; it is recorded as the outcome |
| The process is killed with `SIGINT`/`SIGTERM` | Buffered records are flushed first, then the default behaviour applies |
| The process crashes hard (`SIGKILL`, out of memory) | Up to 200 buffered records per package (or 2 seconds of them) are lost |
| Many processes (cluster, workers, replicas) | Each writes its own file; `check` reads all of them |

## Bring the recordings to CI

Copy the folder (for example `.shadow/recordings/dayjs@1.11.10/`) into the
repository, or into the artifact your CI restores, and run `check` or the
GitHub Action as usual. Recordings from several servers can be merged by copying
their files into the same folder; each session has its own file.

## Keep the folder small

A server that records for weeks keeps adding one file per process. Delete old
sessions on a schedule, and keep only the version you are about to upgrade from:

```bash
npx shadow-upgrade clean --older-than 14 --dry-run   # see what would go
npx shadow-upgrade clean --older-than 14 --dir /var/lib/shadow
npx shadow-upgrade clean --keep-latest --dir /var/lib/shadow
```

`--older-than` reads each session's start time from its metadata, and removes
version folders it leaves empty.

## Stop recording

Remove `NODE_OPTIONS` (or the `record` wrapper) and restart. Nothing else stays
installed in your process.
