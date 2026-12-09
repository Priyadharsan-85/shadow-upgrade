import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { isPathSpecifier, isRunnerLoader, packageSpecifier } from '../src/recorder/specifiers';

describe('import specifiers', () => {
  const root = path.resolve('/app');
  const file = (...parts: string[]) => path.join(root, 'node_modules', ...parts);

  it('tells file paths from package names', () => {
    assert.equal(isPathSpecifier('/app/node_modules/easydate/index.js'), true);
    assert.equal(isPathSpecifier('file:///app/node_modules/easydate/index.js'), true);
    assert.equal(isPathSpecifier('C:\\app\\node_modules\\easydate\\index.js'), true);
    assert.equal(isPathSpecifier('easydate'), false);
    assert.equal(isPathSpecifier('@scope/pkg/sub'), false);
  });

  it("knows the test runners' own loaders", () => {
    assert.equal(isRunnerLoader(file('vite-node', 'dist', 'client.mjs')), true);
    assert.equal(isRunnerLoader(file('vitest', 'dist', 'chunks', 'execute.js')), true);
    assert.equal(isRunnerLoader(file('@vitest', 'runner', 'dist', 'index.js')), true);
    assert.equal(isRunnerLoader(file('some-lib', 'index.js')), false);
    assert.equal(isRunnerLoader(path.join(root, 'src', 'vitest', 'helper.js')), false, 'only inside node_modules');
  });

  it('records the main entry by package name, and other files by subpath', () => {
    const entry = file('easydate', 'index.js');
    assert.equal(packageSpecifier(entry, 'easydate', entry), 'easydate');
    assert.equal(packageSpecifier(file('date-fns', 'format.js'), 'date-fns', file('date-fns', 'index.js')), 'date-fns/format.js');
    assert.equal(packageSpecifier(file('@scope', 'pkg', 'lib', 'a.js'), '@scope/pkg', undefined), '@scope/pkg/lib/a.js');
  });
});
