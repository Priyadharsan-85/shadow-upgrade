#!/usr/bin/env node
// Runs every compiled *.test.js file with the built-in Node.js test runner.
// Listing files explicitly works the same on every supported Node version and OS.
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', 'build-test', 'test');
const filter = process.argv[2];

function collect(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collect(full));
    else if (entry.name.endsWith('.test.js')) files.push(full);
  }
  return files;
}

if (!fs.existsSync(root)) {
  console.error('No compiled tests found. Run "npm run build:test" first.');
  process.exit(1);
}

const files = collect(root)
  .filter((file) => !filter || file.includes(filter))
  .sort();

if (files.length === 0) {
  console.error(filter ? `No test files match "${filter}".` : 'No test files found.');
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
