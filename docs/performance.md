# Performance

What the recorder costs per call, so you can decide how to record real traffic.
Replaying and comparing (`check`, `review`) run in CI and are not on your
application's path.

## Measuring

```bash
npm run build
node scripts/bench-recorder.js --seconds 2
```

The script calls the easydate test fixture in a loop with the same `Recorder`,
redactor, call site capture and JSON-lines store that `shadow-upgrade record`
uses, writing to a temporary folder. Identical calls from one line are stored
only once, so the loop measures the whole recording path without filling the
disk.

## Results

Node v24.18.0 on Windows x64, AMD Ryzen 5 7535HS, 1 second per mode:

| Call | Mode | Calls per second | Added per call |
| --- | --- | ---: | ---: |
| `easydate.format(ms)` | without the recorder | 3,748,771 | — |
| `easydate.format(ms)` | recorded, every call | 39,470 | +25.07 µs |
| `easydate.format(ms)` | sampled at 5% | 413,997 | +2.15 µs |
| `easydate.format(ms)` | sampled at 1% | 526,859 | +1.63 µs |
| `easydate.format(ms)` | after `--max-calls` is reached | 665,058 | +1.24 µs |
| `easydate(ms).add(1).format()` | without the recorder | 2,301,856 | — |
| `easydate(ms).add(1).format()` | recorded, every call | 5,094 | +195.87 µs |
| `easydate(ms).add(1).format()` | sampled at 5% | 108,632 | +8.77 µs |
| `easydate(ms).add(1).format()` | sampled at 1% | 368,516 | +2.28 µs |
| `easydate(ms).add(1).format()` | after `--max-calls` is reached | 1,413,930 | +0.27 µs |

Numbers vary between runs, the smallest ones (around 1 µs) the most; compare
modes within one run.

A chained call costs more because each step is a recorded call, and each
returned library object is snapshotted.

## What this means

- **Tests and staging:** recording every call adds tens of microseconds per
  library call. For a test suite this is usually unnoticeable next to the
  test's own work.
- **Production traffic:** record with `--sample` (for example `--sample 1%`).
  A call that is not sampled pays only for the proxy, about 1 to 2 µs.
- **Long-running processes:** after `--max-calls` (20,000 per package per
  process by default), calls go straight through the proxy.

## History

- **0.11.0:** call sites are read from V8's structured stack frames, with a
  per-file cache, instead of formatting and parsing the stack as text
  ([#75](https://github.com/Priyadharsan-85/shadow-upgrade/issues/75)).
  Recording every `easydate.format(ms)` call went from +51.7 µs to +25.1 µs,
  and a sampled chained call at 5% from +15.7 µs to +8.8 µs, measured with the
  same script on the same machine.
