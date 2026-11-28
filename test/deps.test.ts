import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { cleanRange, detectDependencyChanges, diffDependencies, directDependencyVersions } from '../src/deps';
import { removeDir, tempDir } from './helpers';

describe('dependency versions', () => {
  it('cleans single-version ranges only', () => {
    assert.equal(cleanRange('^1.2.3'), '1.2.3');
    assert.equal(cleanRange('~2.0.0-beta.1'), '2.0.0-beta.1');
    assert.equal(cleanRange('>=1 <2'), '>=1 <2');
    assert.equal(cleanRange('latest'), 'latest');
  });

  it('prefers exact versions from the lockfile', () => {
    const versions = directDependencyVersions(
      { dependencies: { dayjs: '^1.11.0', lodash: '^4.17.0' }, devDependencies: { typescript: '^5.0.0' } },
      { packages: { 'node_modules/dayjs': { version: '1.11.13' } }, dependencies: { lodash: { version: '4.17.21' } } },
    );
    assert.deepEqual([...versions], [
      ['dayjs', '1.11.13'],
      ['lodash', '4.17.21'],
    ]);
  });

  it('lists changed dependencies only', () => {
    const before = new Map([
      ['a', '1.0.0'],
      ['b', '2.0.0'],
      ['removed', '1.0.0'],
    ]);
    const after = new Map([
      ['b', '3.0.0'],
      ['a', '1.0.0'],
      ['added', '1.0.0'],
    ]);
    assert.deepEqual(diffDependencies(before, after), [{ name: 'b', from: '2.0.0', to: '3.0.0' }]);
  });
});

describe('detectDependencyChanges', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const write = (deps: Record<string, string>, locked: Record<string, string>) => {
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'app', dependencies: deps }));
    const packages = Object.fromEntries(Object.entries(locked).map(([name, version]) => [`node_modules/${name}`, { version }]));
    fs.writeFileSync(path.join(repo, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }));
  };

  before(() => {
    repo = tempDir('git');
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    write({ easydate: '^2.0.0', other: '^1.0.0' }, { easydate: '2.0.0', other: '1.0.0' });
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('tag', 'base');
    write({ easydate: '^3.0.0', other: '^1.0.0' }, { easydate: '3.0.0', other: '1.0.0' });
  });

  after(() => removeDir(repo));

  it('compares a revision with the working tree', () => {
    assert.deepEqual(detectDependencyChanges({ base: 'base', cwd: repo }), [{ name: 'easydate', from: '2.0.0', to: '3.0.0' }]);
  });

  it('compares two revisions', () => {
    git('commit', '-q', '-am', 'upgrade');
    assert.deepEqual(detectDependencyChanges({ base: 'base', head: 'HEAD', cwd: repo }), [{ name: 'easydate', from: '2.0.0', to: '3.0.0' }]);
  });

  it('explains a missing base revision', () => {
    assert.throws(() => detectDependencyChanges({ base: 'does-not-exist', cwd: repo }), /fetch-depth/);
  });
});

describe('detectDependencyChanges with yarn and pnpm', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const yarnLock = (version: string) => `# yarn lockfile v1\n\ndayjs@^1.11.0:\n  version "${version}"\n`;
  const pnpmLock = (version: string) =>
    `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      dayjs:\n        specifier: ^1.11.0\n        version: ${version}\n`;

  before(() => {
    repo = tempDir('git-locks');
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    // The range in package.json never changes: only the lockfile is bumped,
    // as Dependabot does for upgrades inside the declared range.
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'app', dependencies: { dayjs: '^1.11.0' } }));
    fs.writeFileSync(path.join(repo, 'yarn.lock'), yarnLock('1.11.10'));
    git('add', '.');
    git('commit', '-q', '-m', 'yarn base');
    git('tag', 'yarn-base');
    fs.writeFileSync(path.join(repo, 'yarn.lock'), yarnLock('1.11.13'));
    git('commit', '-q', '-am', 'bump dayjs in yarn.lock');
    git('tag', 'yarn-head');

    git('rm', '-q', 'yarn.lock');
    fs.writeFileSync(path.join(repo, 'pnpm-lock.yaml'), pnpmLock('1.11.10'));
    git('add', '.');
    git('commit', '-q', '-m', 'pnpm base');
    git('tag', 'pnpm-base');
    fs.writeFileSync(path.join(repo, 'pnpm-lock.yaml'), pnpmLock('1.11.13'));
  });

  after(() => removeDir(repo));

  it('finds an upgrade that only changed yarn.lock', () => {
    assert.deepEqual(detectDependencyChanges({ base: 'yarn-base', head: 'yarn-head', cwd: repo }), [{ name: 'dayjs', from: '1.11.10', to: '1.11.13' }]);
  });

  it('finds an upgrade that only changed pnpm-lock.yaml', () => {
    assert.deepEqual(detectDependencyChanges({ base: 'pnpm-base', cwd: repo }), [{ name: 'dayjs', from: '1.11.10', to: '1.11.13' }]);
  });
});
