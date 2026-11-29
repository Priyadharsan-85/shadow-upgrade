'use strict';
// Test fixture: besides computing, this library writes files and starts processes.
// Under the replay sandbox only compute() may run.
const childProcess = require('node:child_process');
const fs = require('node:fs');

exports.compute = (n) => n * 2;

/** Writes a file and says so. */
exports.writeNote = (file, text) => {
  fs.writeFileSync(file, text);
  return 'written';
};

/** Starts another process. */
exports.nodeVersion = () => childProcess.execFileSync(process.execPath, ['--version'], { encoding: 'utf8' }).trim();

