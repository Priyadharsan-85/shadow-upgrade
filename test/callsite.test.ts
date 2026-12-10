import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { captureCallsite, displayPath, findAppFrame, parseStackLine } from '../src/callsite';

describe('callsite', () => {
  const cwd = path.resolve('/project');
  const appFile = path.join(cwd, 'src', 'invoice.js');
  const libFile = path.join(cwd, 'node_modules', 'easydate', 'index.js');
  const recorderDir = path.join(cwd, 'node_modules', 'shadow-upgrade', 'dist');

  it('parses named, anonymous, async and file URL frames', () => {
    assert.deepEqual(parseStackLine(`    at render (${appFile}:42:7)`), { file: appFile, line: 42, column: 7, fn: 'render' });
    assert.deepEqual(parseStackLine(`    at ${appFile}:3:1`), { file: appFile, line: 3, column: 1 });
    assert.deepEqual(parseStackLine(`    at async load (${appFile}:9:2)`), { file: appFile, line: 9, column: 2, fn: 'load' });
    assert.deepEqual(parseStackLine(`    at ${pathToFileURL(appFile).href}:5:6`), { file: appFile, line: 5, column: 6 });
    assert.equal(parseStackLine('Error: boom'), undefined);
  });

  it('skips internals, dependencies and the recorder', () => {
    const stack = [
      'Error',
      `    at Recorder.invoke (${path.join(cwd, 'tools', 'rec.js')}:1:1)`,
      `    at format (${libFile}:10:3)`,
      '    at Module._compile (node:internal/modules/cjs/loader:1554:14)',
      `    at makeInvoice (${appFile}:42:7)`,
    ].join('\n');
    assert.equal(findAppFrame(stack, { cwd, ignoreDirs: [path.join(cwd, 'tools')] }), 'src/invoice.js:42');
    assert.equal(findAppFrame(`    at x (${path.join(recorderDir, 'wrap.js')}:1:1)`, { cwd }), undefined);
  });

  it('shows paths relative to the project with forward slashes', () => {
    assert.equal(displayPath(appFile, cwd), 'src/invoice.js');
    const outside = path.resolve('/elsewhere/file.js');
    assert.equal(displayPath(outside, cwd), outside.split(path.sep).join('/'));
  });

  it('skips frames inside node_modules and ignored folders when capturing, on every OS', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-callsite-'));
    try {
      // A dependency and a "recorder" that both call captureCallsite on behalf of the test.
      const dependency = path.join(dir, 'node_modules', 'lib', 'index.js');
      const recorder = path.join(dir, 'tools', 'rec.js');
      fs.mkdirSync(path.dirname(dependency), { recursive: true });
      fs.mkdirSync(path.dirname(recorder), { recursive: true });
      fs.writeFileSync(dependency, 'module.exports = (fn) => fn();\n');
      fs.writeFileSync(recorder, 'module.exports = (fn) => fn();\n');
      const viaDependency = require(dependency) as (fn: () => unknown) => unknown;
      const viaRecorder = require(recorder) as (fn: () => unknown) => unknown;
      const options = { cwd: process.cwd(), ignoreDirs: [path.join(dir, 'tools')] };
      const site = viaRecorder(() => viaDependency(() => captureCallsite(options))) as string | undefined;
      assert.match(site ?? '', /callsite\.test\.js:\d+$/);
      // A second call is answered from the per-file cache and must give the same file.
      const again = viaRecorder(() => viaDependency(() => captureCallsite(options))) as string | undefined;
      assert.equal(again?.replace(/:\d+$/, ''), site?.replace(/:\d+$/, ''));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('captures the caller of the current function', () => {
    const site = captureCallsite({ cwd: process.cwd() });
    assert.ok(site, 'expected a callsite');
    assert.match(site, /callsite\.test\.js:\d+$/);
  });

  describe('with a source-mapping Error.prepareStackTrace installed', () => {
    const original = Error.prepareStackTrace;
    const install = (prepare: typeof Error.prepareStackTrace) => {
      Error.prepareStackTrace = prepare;
    };
    const restore = () => {
      Error.prepareStackTrace = original;
    };

    it('reports the position the source map gives', () => {
      // Stands in for Vitest's or source-map-support's: maps this file to its TypeScript source.
      install((error, frames) =>
        `${String(error)}${frames.map((frame) => `\n    at ${String(frame.getFileName()).replace(/\.js$/, '.ts')}:1234:5`).join('')}`);
      try {
        assert.equal(captureCallsite({ cwd: process.cwd() })?.replace(/^.*[\\/]/, ''), 'callsite.test.ts:1234');
      } finally {
        restore();
      }
    });

    it('keeps the unmapped position when the function throws or returns something else', () => {
      for (const prepare of [() => { throw new Error('broken'); }, () => ['not', 'text'], () => 'no frame here']) {
        install(prepare);
        try {
          assert.match(captureCallsite({ cwd: process.cwd() }) ?? '', /callsite\.test\.js:\d+$/);
        } finally {
          restore();
        }
      }
    });

    it('keeps the unmapped position when the mapped file is not application code', () => {
      install((error, frames) => `${String(error)}${frames.map(() => `\n    at ${libFile}:7:1`).join('')}`);
      try {
        assert.match(captureCallsite({ cwd: process.cwd() }) ?? '', /callsite\.test\.js:\d+$/);
      } finally {
        restore();
      }
    });
  });
});
