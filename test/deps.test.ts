import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { cleanRange, detectDependencyChanges, diffDependencies, directDependencyVersions, matchWorkspaces, workspacePatterns } from '../src/deps';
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

describe('workspaces', () => {
  it('reads workspace patterns from package.json and pnpm-workspace.yaml', () => {
    assert.deepEqual(workspacePatterns({ workspaces: ['packages/*', 'apps/web'] }), ['packages/*', 'apps/web']);
    assert.deepEqual(workspacePatterns({ workspaces: { packages: ['libs/*'] } }), ['libs/*']);
    const yaml = "packages:\n  - 'packages/*'\n  - \"apps/**\" # every app\n  - '!**/test/**'\ncatalog:\n  - ignored\n";
    assert.deepEqual(workspacePatterns({}, yaml), ['packages/*', 'apps/**', '!**/test/**']);
    assert.deepEqual(workspacePatterns(undefined), []);
  });

  it('matches folders like npm and pnpm do', () => {
    const folders = ['packages/web', 'packages/api', 'packages/web/node_modules/x', 'apps/site', 'apps/site/admin', 'apps/test/demo', 'docs'];
    assert.deepEqual(matchWorkspaces(['packages/*'], folders), ['packages/api', 'packages/web']);
    assert.deepEqual(matchWorkspaces(['./apps/**/', '!**/test/**'], folders), ['apps/site', 'apps/site/admin']);
    assert.deepEqual(matchWorkspaces(['docs'], folders), ['docs']);
  });
});

describe('detectDependencyChanges in workspaces', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const writeJson = (file: string, value: unknown) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), JSON.stringify(value));
  };
  const npmLock = (dayjs: string, webMs: string) => ({
    lockfileVersion: 3,
    packages: {
      '': { name: 'mono', workspaces: ['packages/*'] },
      'node_modules/web': { resolved: 'packages/web', link: true },
      'node_modules/api': { resolved: 'packages/api', link: true },
      'node_modules/dayjs': { version: dayjs },
      'node_modules/ms': { version: '2.0.0' },
      'packages/web/node_modules/ms': { version: webMs },
    },
  });
  const pnpmLock = (dayjs: string) =>
    [
      "lockfileVersion: '9.0'",
      '',
      'importers:',
      '',
      '  .:',
      '    dependencies:',
      '      ms:',
      '        specifier: ^2.0.0',
      '        version: 2.0.0',
      '',
      '  packages/web:',
      '    dependencies:',
      '      dayjs:',
      '        specifier: ^1.11.0',
      `        version: ${dayjs}`,
      '',
      'packages:',
      '',
    ].join('\n');

  before(() => {
    repo = tempDir('git-workspaces');
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    writeJson('package.json', { name: 'mono', workspaces: ['packages/*'], dependencies: { ms: '^2.0.0' } });
    writeJson('packages/web/package.json', { name: 'web', dependencies: { dayjs: '^1.11.0', ms: '^2.1.0', api: '*' } });
    writeJson('packages/api/package.json', { name: 'api', dependencies: { dayjs: '^1.11.0' } });
    writeJson('package-lock.json', npmLock('1.11.10', '2.1.2'));
    git('add', '.');
    git('commit', '-q', '-m', 'npm base');
    git('tag', 'npm-base');
    writeJson('package-lock.json', npmLock('1.11.13', '2.1.3'));
    git('commit', '-q', '-am', 'bump dayjs and the nested ms');
    git('tag', 'npm-head');

    git('rm', '-q', 'package-lock.json');
    writeJson('package.json', { name: 'mono', dependencies: { ms: '^2.0.0' } });
    fs.writeFileSync(path.join(repo, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/web'\n");
    fs.writeFileSync(path.join(repo, 'pnpm-lock.yaml'), pnpmLock('1.11.10'));
    git('add', '.');
    git('commit', '-q', '-m', 'pnpm base');
    git('tag', 'pnpm-base');
    fs.writeFileSync(path.join(repo, 'pnpm-lock.yaml'), pnpmLock('1.11.13'));
  });

  after(() => removeDir(repo));

  it("checks each workspace package's dependencies, merging the same upgrade", () => {
    assert.deepEqual(detectDependencyChanges({ base: 'npm-base', head: 'npm-head', cwd: repo }), [
      { name: 'dayjs', from: '1.11.10', to: '1.11.13', workspaces: ['packages/api', 'packages/web'] },
      { name: 'ms', from: '2.1.2', to: '2.1.3', workspaces: ['packages/web'] },
    ]);
  });

  it('reads pnpm workspaces from the importers of pnpm-lock.yaml, in the working tree too', () => {
    assert.deepEqual(detectDependencyChanges({ base: 'pnpm-base', cwd: repo }), [{ name: 'dayjs', from: '1.11.10', to: '1.11.13', workspaces: ['packages/web'] }]);
  });
});

describe('detectDependencyChanges in yarn workspaces', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const writeJson = (file: string, value: unknown) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), JSON.stringify(value));
  };
  // Two ranges of dayjs, as yarn classic writes them: one entry per range.
  const yarnLock = (web: string, admin: string) =>
    ['# yarn lockfile v1', '', 'dayjs@^1.10.0:', `  version "${admin}"`, '', 'dayjs@^1.11.0:', `  version "${web}"`, '', 'ms@^2.0.0:', '  version "2.1.3"', ''].join('\n');

  before(() => {
    repo = tempDir('git-yarn-workspaces');
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    // yarn's object form of "workspaces".
    writeJson('package.json', { name: 'mono', private: true, workspaces: { packages: ['apps/*'] } });
    writeJson('apps/web/package.json', { name: 'web', dependencies: { dayjs: '^1.11.0' } });
    writeJson('apps/admin/package.json', { name: 'admin', dependencies: { dayjs: '^1.10.0' } });
    fs.writeFileSync(path.join(repo, 'yarn.lock'), yarnLock('1.11.10', '1.10.8'));
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('tag', 'base');
    // Only the ^1.11.0 entry moves, and the pull request adds a new workspace.
    fs.writeFileSync(path.join(repo, 'yarn.lock'), yarnLock('1.11.13', '1.10.8'));
    writeJson('apps/new/package.json', { name: 'new', dependencies: { ms: '^2.0.0' } });
    git('add', '.');
    git('commit', '-q', '-m', 'upgrade dayjs, add a workspace');
    git('tag', 'head');
  });

  after(() => removeDir(repo));

  it('resolves each workspace by its own range, and ignores dependencies of a new workspace', () => {
    assert.deepEqual(detectDependencyChanges({ base: 'base', head: 'head', cwd: repo }), [{ name: 'dayjs', from: '1.11.10', to: '1.11.13', workspaces: ['apps/web'] }]);
  });
});
