#!/usr/bin/env node
// Records the projects of the upgrade study and writes the cases file for
// scripts/study.js, and not-recorded.json next to it with the projects that
// could not be recorded.
//
//   npm run build
//   node scripts/study-collect.js study/projects.json --work .study-work --out study/cases.json
//
// This clones each project, runs its install and its tests: run it in a
// disposable environment, such as the container in study/Dockerfile. See
// docs/study.md.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

const USAGE = 'Usage: node scripts/study-collect.js <projects.json> --work <folder> --out <cases.json> [--timeout <minutes>] [--resume]\n';

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { work: { type: 'string' }, out: { type: 'string' }, timeout: { type: 'string' }, resume: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (positionals.length !== 1 || !values.work || !values.out) {
    process.stderr.write(USAGE);
    return 2;
  }
  const root = path.resolve(__dirname, '..');
  let collect;
  try {
    collect = require(path.join(root, 'dist', 'study-collect.js'));
  } catch {
    process.stderr.write('study-collect: build first with "npm run build".\n');
    return 2;
  }
  const minutes = values.timeout === undefined ? undefined : Number(values.timeout);
  if (minutes !== undefined && !(minutes > 0)) throw new Error(`--timeout must be a number of minutes (got "${values.timeout}")`);

  const projectsFile = path.resolve(positionals[0]);
  const projects = collect.validateProjects(JSON.parse(fs.readFileSync(projectsFile, 'utf8')));
  const casesFile = path.resolve(values.out);
  const { cases, problems } = collect.collectRecordings(projects, {
    work: path.resolve(values.work),
    casesFile,
    projectsDir: path.dirname(projectsFile),
    cli: path.join(root, 'dist', 'cli', 'index.js'),
    ...(minutes ? { timeoutMs: minutes * 60_000 } : {}),
    resume: values.resume === true,
    onResume: (project) => process.stderr.write(`study-collect:   reusing the recording made earlier at ${project.commit.slice(0, 7)}\n`),
    onProject: (project, index) => process.stderr.write(`study-collect: [${index + 1}/${projects.length}] ${project.name ?? project.repo}\n`),
  });
  fs.mkdirSync(path.dirname(casesFile), { recursive: true });
  fs.writeFileSync(casesFile, `${JSON.stringify(cases, null, 2)}\n`);
  // For the results: which projects dropped out, and why.
  const notRecordedFile = path.join(path.dirname(casesFile), 'not-recorded.json');
  fs.writeFileSync(notRecordedFile, `${JSON.stringify(problems, null, 2)}\n`);
  for (const problem of problems) process.stderr.write(`study-collect: skipped ${problem.name} (${problem.step}): ${problem.message}\n`);
  process.stderr.write(`study-collect: ${cases.length} of ${projects.length} projects recorded; cases written to ${casesFile}\n`);
  return cases.length > 0 ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`study-collect: ${error.message}\n`);
  process.exitCode = 1;
}
