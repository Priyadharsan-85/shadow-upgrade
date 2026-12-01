import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { findPackageRoot, owningPackage, packageDir, packageNameOf, safePackageName } from '../src/pkg';

describe('package helpers', () => {
  it('extracts package names from specifiers', () => {
    assert.equal(packageNameOf('lodash'), 'lodash');
    assert.equal(packageNameOf('lodash/fp'), 'lodash');
    assert.equal(packageNameOf('@scope/pkg'), '@scope/pkg');
    assert.equal(packageNameOf('@scope/pkg/deep/file.js'), '@scope/pkg');
    for (const request of ['./local', '../up', '/abs/file', 'node:fs', '#internal', 'file:///x.js', '@scope', 'C:\\x\\y.js']) {
      assert.equal(packageNameOf(request), undefined, request);
    }
  });

  it('finds the package root of a resolved file', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-pkg-'));
    try {
      const lib = packageDir(root, '@acme/dates');
      fs.mkdirSync(path.join(lib, 'dist', 'esm'), { recursive: true });
      fs.writeFileSync(path.join(lib, 'package.json'), JSON.stringify({ name: '@acme/dates', version: '1.2.3' }));
      // A nested package.json without the right name must be skipped.
      fs.writeFileSync(path.join(lib, 'dist', 'package.json'), JSON.stringify({ type: 'commonjs' }));
      const file = path.join(lib, 'dist', 'esm', 'index.js');
      assert.equal(findPackageRoot(file, '@acme/dates'), lib);
      assert.equal(findPackageRoot(file, 'other'), undefined);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('names the package a file in node_modules belongs to', () => {
    assert.equal(owningPackage('/app/node_modules/wrapper/lib/index.js'), 'wrapper');
    assert.equal(owningPackage('C:\\app\\node_modules\\@acme\\dates\\index.js'), '@acme/dates');
    assert.equal(owningPackage('/app/node_modules/a/node_modules/b/index.js'), 'b', 'the innermost package');
    assert.equal(owningPackage('/app/src/index.js'), undefined);
  });

  it('makes folder-safe names', () => {
    assert.equal(safePackageName('@scope/pkg'), '@scope+pkg');
    assert.equal(safePackageName('dayjs'), 'dayjs');
  });
});
