#!/usr/bin/env node
// Measures what the recorder costs per call.
//
//   npm run build
//   node scripts/bench-recorder.js [--seconds 1]
//
// Uses the easydate test fixture and the same Recorder, redactor, callsite
// capture and JSON-lines store as `shadow-upgrade record`, writing to a
// temporary folder that is removed afterwards. Prints calls per second and the
// added cost per call for each mode.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');

const root = path.resolve(__dirname, '..');
let lib;
try {
  lib = require(path.join(root, 'dist', 'index.js'));
} catch {
  process.stderr.write('bench: build first with "npm run build".\n');
  process.exit(2);
}
const easydate = require(path.join(root, 'test', 'fixtures', 'easydate-2'));

const { values } = parseArgs({ options: { seconds: { type: 'string', default: '1' } } });
const seconds = Number(values.seconds);
if (!(seconds > 0)) throw new Error(`--seconds must be a positive number (got "${values.seconds}")`);

const DEC_5 = Date.UTC(2026, 11, 5);
const workloads = {
  'easydate.format(ms)': (d) => d.format(DEC_5),
  'easydate(ms).add(1).format()': (d) => d(DEC_5).add(1).format(),
};

/** Calls `fn` in batches until `seconds` have passed; returns calls per second. */
function measure(fn) {
  for (let i = 0; i < 2000; i++) fn(); // warm up
  const budget = seconds * 1e9;
  let calls = 0;
  const start = process.hrtime.bigint();
  let elapsed = 0n;
  while (elapsed < budget) {
    for (let i = 0; i < 500; i++) fn();
    calls += 500;
    elapsed = process.hrtime.bigint() - start;
  }
  return calls / (Number(elapsed) / 1e9);
}

function recorded(options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-bench-'));
  const store = new lib.RecordingStore(dir, 'bench');
  const recorder = new lib.Recorder({
    pkg: 'easydate',
    version: '2.0.0',
    session: 'bench',
    sink: (record) => store.add(record),
    redactor: lib.createRedactor(),
    ...options,
  });
  return { wrapped: recorder.wrapModule(easydate, 'easydate'), done: () => (store.flush(), fs.rmSync(dir, { recursive: true, force: true })) };
}

const modes = [
  ['without the recorder', () => ({ wrapped: easydate, done: () => undefined })],
  // No call limit here: a fast loop would otherwise reach the default 20,000 and
  // measure the cheap path below instead. Identical calls from one line are still
  // stored once; chained calls make new objects, so each of their records is kept.
  ['recorded, every call', () => recorded({ maxCalls: Infinity })],
  ['sampled at 5%', () => recorded({ sample: 0.05, maxCalls: Infinity })],
  ['sampled at 1%', () => recorded({ sample: 0.01, maxCalls: Infinity })],
  ['after --max-calls is reached', () => recorded({ maxCalls: 0 })],
];

const rows = [];
for (const [workload, call] of Object.entries(workloads)) {
  let baseline;
  for (const [mode, setup] of modes) {
    const { wrapped, done } = setup();
    const perSecond = measure(() => call(wrapped));
    done();
    baseline ??= perSecond;
    const addedUs = (1e6 / perSecond - 1e6 / baseline).toFixed(2);
    rows.push([workload, mode, Math.round(perSecond).toLocaleString('en-US'), mode === modes[0][0] ? '—' : `+${addedUs} µs`]);
  }
}

process.stdout.write(`Node ${process.version} on ${os.platform()} ${os.arch()}, ${os.cpus()[0]?.model ?? 'unknown CPU'}\n\n`);
process.stdout.write(`| Call | Mode | Calls per second | Added per call |\n| --- | --- | ---: | ---: |\n`);
for (const [workload, mode, perSecond, added] of rows) process.stdout.write(`| \`${workload}\` | ${mode} | ${perSecond} | ${added} |\n`);
