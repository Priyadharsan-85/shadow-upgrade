'use strict';
// `shadow-upgrade/jest` for Jest 26 and 27, which ignore package.json "exports"
// and cannot load `node:` built-ins through their module registry. Load the
// setup with Node's own require, and give it this test file's Jest globals.
// Jest 28 and later use "exports" and load dist/jest.js directly.
// (Jest replaces module.createRequire with its own; a Module's require is Node's.)
const Module = require('module');

const host = new Module(__filename);
host.filename = __filename;
host.paths = Module._nodeModulePaths(__dirname);
const { setupJest } = host.require('./dist/jest.js');

setupJest({
  jest: typeof jest === 'undefined' ? undefined : jest,
  afterAll: typeof afterAll === 'undefined' ? undefined : afterAll,
});
