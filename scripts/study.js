#!/usr/bin/env node
// Runs the upgrade study over a cases file and prints a Markdown summary.
//
//   npm run build
//   node scripts/study.js study/cases.json [--out results.md] [--json results.json] [--timeout 120] [--cache-dir .study-cache]
//     [--not-recorded study/not-recorded.json]
//
// Each case points at recordings that already exist (made with
// `shadow-upgrade record`); see docs/study.md. Nothing is recorded here, and
// replays run sandboxed, as in `shadow-upgrade check`.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: 'string' }, json: { type: 'string' }, 'not-recorded': { type: 'string' }, timeout: { type: 'string' }, 'cache-dir': { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help || positionals.length !== 1) {
    process.stdout.write('Usage: node scripts/study.js <cases.json> [--out results.md] [--json results.json] [--timeout <seconds>] [--cache-dir <folder>] [--not-recorded <not-recorded.json>]\n');
    return values.help ? 0 : 2;
  }
  let study;
  try {
    study = require(path.resolve(__dirname, '..', 'dist', 'study.js'));
  } catch {
    process.stderr.write('study: build first with "npm run build".\n');
    return 2;
  }
  const casesFile = path.resolve(positionals[0]);
  const cases = study.validateCases(JSON.parse(fs.readFileSync(casesFile, 'utf8')));
  const timeout = values.timeout === undefined ? undefined : Number(values.timeout);
  if (timeout !== undefined && !(timeout > 0)) throw new Error(`--timeout must be a number of seconds (got "${values.timeout}")`);

  const rows = await study.runStudy(cases, {
    base: path.dirname(casesFile),
    ...(timeout ? { timeoutMs: timeout * 1000 } : {}),
    ...(values['cache-dir'] ? { cacheDir: path.resolve(values['cache-dir']) } : {}),
    onCase: (item, index) => process.stderr.write(`study: [${index + 1}/${cases.length}] ${item.name ?? item.pkg}\n`),
  });
  const notRecorded = values['not-recorded'] ? JSON.parse(fs.readFileSync(path.resolve(values['not-recorded']), 'utf8')) : [];
  const markdown = study.studyMarkdown(rows, notRecorded);
  if (values.out) fs.writeFileSync(path.resolve(values.out), markdown);
  else process.stdout.write(markdown);
  if (values.json) fs.writeFileSync(path.resolve(values.json), `${JSON.stringify(rows, null, 2)}\n`);
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`study: ${error.message}\n`);
    process.exitCode = 1;
  },
);
