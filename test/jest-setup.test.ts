import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { esmNamespace, setupJest } from '../src/jest';
import { listRecorded } from '../src/recordings';
import { fixture, removeDir, tempDir } from './helpers';

/** A stand-in for Jest's globals: records jest.mock factories and afterAll hooks. */
function fakeJest(modules: Record<string, unknown>) {
  const factories = new Map<string, () => unknown>();
  const hooks: Array<() => void> = [];
  return {
    factories,
    hooks,
    globals: {
      jest: {
        mock: (name: string, factory: () => unknown) => factories.set(name, factory),
        requireActual: (name: string) => modules[name],
      },
      afterAll: (fn: () => void) => hooks.push(fn),
    },
  };
}

describe('the Jest setup file', () => {
  let dir: string;
  const easydate = require(fixture('easydate-2')) as { format(ms: number): string };
  const easydateFile = path.join(fixture('easydate-2'), 'index.js');
  const resolve = (name: string) => {
    if (name === 'easydate') return easydateFile;
    throw new Error(`Cannot find module '${name}'`);
  };

  before(() => {
    dir = tempDir('jest-setup');
  });

  after(() => removeDir(dir));

  it('does nothing unless shadow-upgrade record runs Jest', () => {
    const fake = fakeJest({ [easydateFile]: easydate });
    assert.deepEqual(setupJest(fake.globals, {}, resolve), { mocked: [] });
    assert.equal(fake.factories.size, 0);
    assert.equal(fake.hooks.length, 0);
  });

  it('does nothing outside Jest', () => {
    assert.deepEqual(setupJest({}, { SHADOW_PACKAGES: 'easydate', SHADOW_DIR: dir }, resolve), { mocked: [] });
  });

  it('replaces recorded packages with recording proxies and writes the recording after the tests', () => {
    const fake = fakeJest({ [easydateFile]: easydate });
    const env = { SHADOW_PACKAGES: 'easydate,not-installed', SHADOW_DIR: dir };
    assert.deepEqual(setupJest(fake.globals, env, resolve), { mocked: ['easydate'] }, 'a package that is not installed is skipped');

    // Mocked by the file the project resolves, so it also works when shadow-upgrade is a symlink.
    assert.deepEqual([...fake.factories.keys()], [easydateFile]);
    const proxied = (fake.factories.get(easydateFile) as () => typeof easydate)();
    assert.equal(proxied.format(Date.UTC(2026, 11, 5)), '05/12/2026', 'the tests see the real behaviour');
    assert.equal(fake.hooks.length, 1);
    for (const hook of fake.hooks) hook();

    assert.deepEqual(
      listRecorded(dir).map((entry) => [entry.pkg, entry.version, entry.calls]),
      [['easydate', '2.0.0', 1]],
    );
    const versionDir = path.join(dir, 'recordings', 'easydate@2.0.0');
    const recording = fs.readdirSync(versionDir).find((file) => file.endsWith('.jsonl')) as string;
    const record = JSON.parse(fs.readFileSync(path.join(versionDir, recording), 'utf8').trim()) as { target: unknown };
    assert.deepEqual(record.target, { kind: 'export', module: 'easydate', path: ['format'] });
  });

  it('replaces them for import too when Jest runs ES modules, sharing one proxy with require()', () => {
    const esmDir = tempDir('jest-setup-esm');
    try {
      const fake = fakeJest({ [easydateFile]: easydate });
      const esmFactories = new Map<string, () => unknown>();
      const globals = { ...fake.globals, jest: { ...fake.globals.jest, unstable_mockModule: (name: string, factory: () => unknown) => esmFactories.set(name, factory) } };
      setupJest(globals, { SHADOW_PACKAGES: 'easydate', SHADOW_DIR: esmDir }, resolve);

      const namespace = (esmFactories.get('easydate') as () => Record<string, unknown>)();
      const required = (fake.factories.get(easydateFile) as () => unknown)();
      assert.equal(namespace.default, required, 'import and require() see the same proxy');
      assert.equal((namespace.format as (ms: number) => string)(Date.UTC(2026, 11, 5)), '05/12/2026');
      assert.equal(namespace.DEFAULT_FORMAT, 'DD/MM/YYYY', 'constants are exported as they are');
      for (const hook of fake.hooks) hook();

      // Only the app's call is recorded, not the reads that built the namespace.
      assert.deepEqual(listRecorded(esmDir).map((entry) => [entry.pkg, entry.calls]), [['easydate', 1]]);
    } finally {
      removeDir(esmDir);
    }
  });

  it('mocks import by the resolved file when Jest cannot resolve the name from the setup file', () => {
    const esmDir = tempDir('jest-setup-esm-linked');
    try {
      const fake = fakeJest({ [easydateFile]: easydate });
      const esmFactories = new Map<string, () => unknown>();
      // As Jest does when shadow-upgrade is a symlink outside the project: the name does not resolve.
      const unstable_mockModule = (name: string, factory: () => unknown) => {
        if (!name.includes('index.js')) throw new Error(`Cannot find module '${name}'`);
        esmFactories.set(name, factory);
      };
      setupJest({ ...fake.globals, jest: { ...fake.globals.jest, unstable_mockModule } }, { SHADOW_PACKAGES: 'easydate', SHADOW_DIR: esmDir }, resolve);
      assert.deepEqual([...esmFactories.keys()], [easydateFile]);
    } finally {
      removeDir(esmDir);
    }
  });
});

describe('esmNamespace', () => {
  it('exports the package as default and each property by name', () => {
    const lib = { format: () => 'x', VERSION: '1.0.0' };
    const wrapped = { format: () => 'wrapped' };
    const namespace = esmNamespace(wrapped, lib);
    assert.equal(namespace.default, wrapped);
    assert.equal(namespace.format, wrapped.format, 'functions come from the proxy');
    assert.equal(namespace.VERSION, '1.0.0', 'plain values come from the package');
  });

  it('keeps the default export of a package compiled from ES modules', () => {
    const lib = { __esModule: true, default: () => 'x', parse: () => 'y' };
    const wrapped = { default: () => 'wrapped default', parse: () => 'wrapped parse' };
    const namespace = esmNamespace(wrapped, lib);
    assert.equal(namespace.default, wrapped.default);
    assert.equal(namespace.parse, wrapped.parse);
    assert.equal('__esModule' in namespace, false);
  });

  it('exports a function or a plain value as default', () => {
    const fn = () => 'x';
    assert.deepEqual(Object.keys(esmNamespace(fn, fn)), ['default']);
    assert.deepEqual(esmNamespace(42, 42), { default: 42 });
  });
});
