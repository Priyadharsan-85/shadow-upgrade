#!/usr/bin/env node
// Finds candidate upgrades for the study on GitHub: Dependabot pull requests
// that bump a direct dependency in a project with a test script. Merged ones by
// default; --unmerged for ones closed without merging, --major for bumps that
// cross a major version (upgrades more likely to break).
// Prints entries for study/projects.json. Needs the GitHub CLI (gh), signed in.
//
//   npm run build
//   node scripts/study-find.js luxon marked --exclude study/projects.json --out candidates.json
//   node scripts/study-find.js js-yaml yaml --major --out breaking.json
//
// Candidates still have to be recorded by the study container: only then is
// it known whether their tests call the package. See docs/study.md.
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

const USAGE = 'Usage: node scripts/study-find.js <package…> [--limit <n>] [--major] [--unmerged] [--exclude <projects.json>] [--out <file>]\n';

// GitHub's search API allows few requests a minute: pause between calls, and
// wait longer when it answers that the rate limit was exceeded.
const PAUSE_MS = 2000;
const RATE_LIMIT_WAITS_MS = [60_000, 120_000];
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function gh(args) {
  for (let attempt = 0; ; attempt++) {
    sleep(PAUSE_MS);
    try {
      return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      const message = `${error.stderr ?? ''}${error.message}`;
      const wait = RATE_LIMIT_WAITS_MS[attempt];
      if (!/rate limit/i.test(message) || wait === undefined) throw error;
      process.stderr.write(`study-find:   GitHub's rate limit: waiting ${wait / 1000} s\n`);
      sleep(wait);
    }
  }
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { limit: { type: 'string' }, major: { type: 'boolean' }, unmerged: { type: 'boolean' }, exclude: { type: 'string' }, out: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (positionals.length === 0) {
    process.stderr.write(USAGE);
    return 2;
  }
  let find;
  try {
    find = require(path.join(__dirname, '..', 'dist', 'study-find.js'));
  } catch {
    process.stderr.write('study-find: build first with "npm run build".\n');
    return 2;
  }
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new Error(`--limit must be a whole number (got "${values.limit}")`);

  const exclude = new Set();
  if (values.exclude) {
    for (const project of JSON.parse(fs.readFileSync(values.exclude, 'utf8'))) {
      const match = /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/.exec(project.repo ?? '');
      if (match) exclude.add(match[1]);
    }
  }
  const projects = [];
  for (const pkg of positionals) {
    process.stderr.write(`study-find: ${pkg}\n`);
    let found;
    try {
      found = find.findCandidates(pkg, {
        gh,
        limit,
        major: values.major,
        unmerged: values.unmerged,
        exclude,
        onSkip: (pr, reason) => process.stderr.write(`study-find:   skipped ${pr.repo}#${pr.number}: ${reason}\n`),
      });
    } catch (error) {
      // Keep what the other packages found.
      process.stderr.write(`study-find:   could not search ${pkg}: ${String(error.stderr || error.message).trim().split('\n')[0]}\n`);
      continue;
    }
    for (const project of found) exclude.add(project.repo.replace(/^https:\/\/github\.com\/|\.git$/g, ''));
    process.stderr.write(`study-find:   ${found.length} candidate${found.length === 1 ? '' : 's'}\n`);
    projects.push(...found);
    // Save after each package: the search is slow, and what was found stays usable if it stops.
    if (values.out) fs.writeFileSync(values.out, `${JSON.stringify(projects, null, 2)}\n`);
  }
  if (values.out) fs.writeFileSync(values.out, `${JSON.stringify(projects, null, 2)}\n`);
  else process.stdout.write(`${JSON.stringify(projects, null, 2)}\n`);
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`study-find: ${error.message}\n`);
  process.exitCode = 1;
}
