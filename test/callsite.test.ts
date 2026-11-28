import assert from 'node:assert/strict';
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

  it('captures the caller of the current function', () => {
    const site = captureCallsite({ cwd: process.cwd() });
    assert.ok(site, 'expected a callsite');
    assert.match(site, /callsite\.test\.js:\d+$/);
  });
});
