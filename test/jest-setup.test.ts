import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setupJest } from '../src/jest';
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
  const resolve = (name: string) => {
    if (name === 'easydate') return path.join(fixture('easydate-2'), 'index.js');
    throw new Error(`Cannot find module '${name}'`);
  };

  before(() => {
    dir = tempDir('jest-setup');
  });

  after(() => removeDir(dir));

  it('does nothing unless shadow-upgrade record runs Jest', () => {
    const fake = fakeJest({ easydate });
    assert.deepEqual(setupJest(fake.globals, {}, resolve), { mocked: [] });
    assert.equal(fake.factories.size, 0);
    assert.equal(fake.hooks.length, 0);
  });

  it('does nothing outside Jest', () => {
    assert.deepEqual(setupJest({}, { SHADOW_PACKAGES: 'easydate', SHADOW_DIR: dir }, resolve), { mocked: [] });
  });

  it('replaces recorded packages with recording proxies and writes the recording after the tests', () => {
    const fake = fakeJest({ easydate });
    const env = { SHADOW_PACKAGES: 'easydate,not-installed', SHADOW_DIR: dir };
    assert.deepEqual(setupJest(fake.globals, env, resolve), { mocked: ['easydate'] }, 'a package that is not installed is skipped');

    const proxied = (fake.factories.get('easydate') as () => typeof easydate)();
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
});
