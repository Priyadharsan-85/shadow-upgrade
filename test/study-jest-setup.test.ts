import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { removeDir, repoRoot, tempDir } from './helpers';

const SCRIPT = path.join(repoRoot, 'scripts', 'study-jest-setup.js');

/** A project folder with these files; runs the setup step in it. */
function setUp(files: Record<string, string>): { dir: string; status: number | null } {
  const dir = tempDir('study-jest-setup');
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  const result = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8' });
  return { dir, status: result.status };
}

/** What Jest would read: the config file, called when it is a function. */
async function loadConfig(file: string): Promise<{ setupFilesAfterEnv?: string[]; projects?: unknown[] }> {
  const loaded = (await import(pathToFileURL(file).href)) as { default: unknown };
  const config = loaded.default;
  return (typeof config === 'function' ? await (config as () => unknown)() : config) as { setupFilesAfterEnv?: string[] };
}

describe('the study setup step for jest.config files', () => {
  const cases: Array<[string, Record<string, string>, string]> = [
    ['an object in jest.config.js', { 'package.json': '{}', 'jest.config.js': "module.exports = { testEnvironment: 'node', setupFilesAfterEnv: ['./own.js'] };" }, 'jest.config.js'],
    ['a function in jest.config.js', { 'package.json': '{}', 'jest.config.js': "module.exports = async () => ({ setupFilesAfterEnv: ['./own.js'] });" }, 'jest.config.js'],
    ['an ES module', { 'package.json': '{"type":"module"}', 'jest.config.js': "export default { setupFilesAfterEnv: ['./own.js'] };" }, 'jest.config.js'],
    ['jest.config.mjs', { 'package.json': '{}', 'jest.config.mjs': "export default { setupFilesAfterEnv: ['./own.js'] };" }, 'jest.config.mjs'],
    ['JSON', { 'package.json': '{}', 'jest.config.json': '{ "setupFilesAfterEnv": ["./own.js"] }' }, 'jest.config.js'],
    ['JSON where .js files are ES modules', { 'package.json': '{"type":"module"}', 'jest.config.json': '{ "setupFilesAfterEnv": ["./own.js"] }' }, 'jest.config.cjs'],
  ];
  for (const [label, files, config] of cases) {
    it(`adds shadow-upgrade/jest after the project's own setup: ${label}`, async () => {
      const { dir, status } = setUp(files);
      try {
        assert.equal(status, 0);
        assert.deepEqual((await loadConfig(path.join(dir, config))).setupFilesAfterEnv, ['./own.js', 'shadow-upgrade/jest']);
      } finally {
        removeDir(dir);
      }
    });
  }

  it('adds it to projects defined inline, and to a config without setup files', async () => {
    const { dir, status } = setUp({ 'package.json': '{}', 'jest.config.js': "module.exports = { projects: [{ displayName: 'a' }, '<rootDir>/b'] };" });
    try {
      assert.equal(status, 0);
      const config = await loadConfig(path.join(dir, 'jest.config.js'));
      assert.deepEqual(config.setupFilesAfterEnv, ['shadow-upgrade/jest']);
      assert.deepEqual(config.projects, [{ displayName: 'a', setupFilesAfterEnv: ['shadow-upgrade/jest'] }, '<rootDir>/b']);
    } finally {
      removeDir(dir);
    }
  });

  it('wraps a TypeScript config, and leaves a config it already wrapped alone', () => {
    const { dir, status } = setUp({ 'package.json': '{}', 'jest.config.ts': 'export default { preset: "ts-jest" };' });
    try {
      assert.equal(status, 0);
      const wrapper = fs.readFileSync(path.join(dir, 'jest.config.ts'), 'utf8');
      assert.match(wrapper, /import config from '\.\/jest\.original\.config';/);
      assert.equal(fs.readFileSync(path.join(dir, 'jest.original.config.ts'), 'utf8'), 'export default { preset: "ts-jest" };');
      const again = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8' });
      assert.equal(again.status, 0);
      assert.equal(fs.readFileSync(path.join(dir, 'jest.original.config.ts'), 'utf8'), 'export default { preset: "ts-jest" };', 'the original is kept');
    } finally {
      removeDir(dir);
    }
  });

  it('fails without a jest.config file', () => {
    const { dir, status } = setUp({ 'package.json': '{}' });
    try {
      assert.equal(status, 1);
    } finally {
      removeDir(dir);
    }
  });
});
