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
| `easydate.format(ms)` | without the recorder | 3,437,578 | — |
| `easydate.format(ms)` | recorded, every call | 18,440 | +53.94 µs |
| `easydate.format(ms)` | sampled at 5% | 235,306 | +3.96 µs |
| `easydate.format(ms)` | sampled at 1% | 406,946 | +2.17 µs |
| `easydate.format(ms)` | after `--max-calls` is reached | 591,239 | +1.40 µs |
| `easydate(ms).add(1).format()` | without the recorder | 2,463,737 | — |
| `easydate(ms).add(1).format()` | recorded, every call | 3,868 | +258.12 µs |
| `easydate(ms).add(1).format()` | sampled at 5% | 90,022 | +10.70 µs |
| `easydate(ms).add(1).format()` | sampled at 1% | 377,000 | +2.25 µs |
| `easydate(ms).add(1).format()` | after `--max-calls` is reached | 1,832,463 | +0.14 µs |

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

Most of the cost of a recorded call is finding the application's call site
(`app.js:5`) in the stack trace; see
[#75](https://github.com/Priyadharsan-85/shadow-upgrade/issues/75).
