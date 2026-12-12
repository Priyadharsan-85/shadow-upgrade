import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { CRA_JEST_SETUP_HINT, doctorChecks, doctorCommand, JEST_SETUP_HINT, jestEsmUnsupported, jestNeedsSetup, jestSetupHint, scriptsReplacingNodeOptions, scriptsRunBy, type DoctorCheck, type DoctorEnvironment } from '../src/cli/commands/doctor';
import type { CliContext } from '../src/cli/context';
import { removeDir, tempDir } from './helpers';

const summary = (checks: DoctorCheck[]) => checks.map((check) => `${check.status}: ${check.message}`);

describe('doctor', () => {
  let project: string;
  const env = (overrides: Partial<DoctorEnvironment> = {}): DoctorEnvironment => ({
    node: '24.0.0',
    cwd: project,
    dir: path.join(project, '.shadow'),
    moduleHooks: true,
    git: true,
    today: new Date('2026-12-03T12:00:00Z'),
    ...overrides,
  });

  before(() => {
    project = tempDir('doctor');
    fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'shop', dependencies: { dayjs: '^1.11.0', ms: '^2.0.0' } }));
    fs.writeFileSync(path.join(project, 'package-lock.json'), '{}');
    // A recording of dayjs, and one of a package the project no longer uses.
    for (const name of ['dayjs@1.11.10', 'left-pad@1.3.0']) {
      const dir = path.join(project, '.shadow', 'recordings', name);
      fs.mkdirSync(dir, { recursive: true });
      const [pkg, version] = name.split('@') as [string, string];
      const call = { v: 1, id: 1, session: 's', pkg, version, target: { kind: 'export', module: pkg, path: ['f'] }, construct: false, async: false, args: [], outcome: { kind: 'return', value: 1 }, replayable: true, exact: true, time: 0 };
      fs.writeFileSync(path.join(dir, 's.jsonl'), `${JSON.stringify(call)}\n`);
    }
  });

  after(() => removeDir(project));

  it('says a project is ready, and points out stale recordings', () => {
    assert.deepEqual(summary(doctorChecks(env())), [
      'ok: Node 24.0.0',
      'ok: import is recorded (module hooks are available)',
      'ok: replay runs sandboxed (stable permission model)',
      'ok: package.json: 2 dependencies recorded by default',
      'ok: package-lock.json: review reads exact versions from it',
      'ok: recordings in .shadow: 2 packages, 2 versions',
      'warn: recorded but no longer a dependency: left-pad (shadow-upgrade clean <package> deletes them)',
      'ok: git work tree: review can compare revisions',
    ]);
  });

  it('warns about what an older Node cannot do, and fails below Node 20', () => {
    const node20 = summary(doctorChecks(env({ node: '20.18.0', moduleHooks: false })));
    assert.ok(node20.includes('warn: import is not recorded on this Node, only require(); use Node 22.15+ or 23.5+ to record ES module imports'));
    assert.ok(node20.includes('warn: check and review cannot replay safely on this Node (no sandbox): run them on Node 22.13+ or 23.5+, e.g. in CI; recording works here'));
    assert.deepEqual(doctorChecks(env({ node: '18.20.0' }))[0], { status: 'fail', message: 'Node 18.20.0: shadow-upgrade needs Node 20 or newer.' });
  });

  it('warns when the Node version no longer gets security fixes', () => {
    const eol = (node: string, today: string) => doctorChecks(env({ node, today: new Date(today) })).filter((check) => /end of life/.test(check.message));
    assert.deepEqual(eol('20.18.0', '2026-12-03T00:00:00Z'), [
      { status: 'warn', message: 'Node 20 reached end of life on 2026-04-30 and gets no security fixes: use a supported long-term release (Node 22, 24, 26)' },
    ]);
    assert.deepEqual(eol('20.18.0', '2026-01-15T00:00:00Z'), [], 'still supported before its end of life');
    assert.equal(eol('25.2.0', '2026-12-03T00:00:00Z').length, 1, 'odd releases end sooner');
    assert.deepEqual(eol('24.11.0', '2026-12-03T00:00:00Z'), []);
    assert.deepEqual(eol('30.0.0', '2026-12-03T00:00:00Z'), [], 'a release missing from the table is not guessed about');
  });

  it('warns when the recorded version is not the one installed', () => {
    const installed = path.join(project, 'node_modules', 'dayjs');
    fs.mkdirSync(installed, { recursive: true });
    try {
      fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ name: 'dayjs', version: '1.11.13' }));
      assert.ok(summary(doctorChecks(env())).includes('warn: dayjs: recorded 1.11.10, installed 1.11.13; record again so checks start from the version you run'));
      fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ name: 'dayjs', version: '1.11.10' }));
      assert.ok(!summary(doctorChecks(env())).some((line) => line.includes('installed')), 'no warning when they match');
    } finally {
      fs.rmSync(path.join(project, 'node_modules'), { recursive: true, force: true });
    }
  });

  it('finds scripts that replace NODE_OPTIONS instead of keeping it', () => {
    assert.deepEqual(
      scriptsReplacingNodeOptions({
        test: 'NODE_OPTIONS=--max-old-space-size=4096 jest',
        'test:ci': 'cross-env NODE_OPTIONS=--no-warnings vitest run',
        keeps: 'NODE_OPTIONS="$NODE_OPTIONS --no-warnings" vitest',
        braces: 'NODE_OPTIONS="${NODE_OPTIONS} --no-warnings" mocha',
        windows: 'set NODE_OPTIONS=%NODE_OPTIONS% --no-warnings && mocha',
        plain: 'mocha',
      }),
      ['test', 'test:ci'],
    );
    assert.deepEqual(scriptsReplacingNodeOptions(undefined), []);
  });

  it('knows which scripts a command runs', () => {
    // The study's matlab-nuxt-app: typecheck scripts replace NODE_OPTIONS, the test script does not.
    const scripts = {
      pretest: 'npm run build',
      test: 'vitest',
      posttest: 'echo done',
      build: 'tsc && npm run copy',
      copy: 'cp -r a b',
      'typecheck:ci': 'NODE_OPTIONS=--max-old-space-size=4096 vue-tsc',
      loop: 'npm run loop',
    };
    assert.deepEqual(scriptsRunBy('npm test -- --run', scripts), ['build', 'copy', 'posttest', 'pretest', 'test']);
    assert.deepEqual(scriptsRunBy('npm run typecheck:ci', scripts), ['typecheck:ci']);
    assert.deepEqual(scriptsRunBy('yarn test', scripts), scriptsRunBy('npm t', scripts));
    assert.deepEqual(scriptsRunBy('pnpm run copy', scripts), ['copy']);
    assert.deepEqual(scriptsRunBy('npm run loop', scripts), ['loop'], 'a script that calls itself is visited once');
    assert.deepEqual(scriptsRunBy('node app.js', scripts), [], 'not a script');
    assert.deepEqual(scriptsRunBy('npm run missing', scripts), []);
    assert.deepEqual(scriptsRunBy('npm test', undefined), []);
  });

  it('knows when Jest runs without the shadow-upgrade setup file', () => {
    const dir = tempDir('jest-config');
    try {
      assert.equal(jestNeedsSetup(dir, {}, ['jest --ci']), true);
      assert.equal(jestNeedsSetup(dir, {}, ['npx jest']), true);
      assert.equal(jestNeedsSetup(dir, {}, ['node_modules/.bin/jest']), true);
      assert.equal(jestNeedsSetup(dir, {}, ['vitest run', 'mocha']), false, 'not Jest');
      assert.equal(jestNeedsSetup(dir, {}, ['jest-runner-eslint']), false, 'a name that only contains jest');
      assert.equal(jestNeedsSetup(dir, { jest: { setupFilesAfterEnv: ['shadow-upgrade/jest'] } }, ['jest']), false, 'set in package.json');
      fs.writeFileSync(path.join(dir, 'jest.config.js'), "module.exports = { setupFilesAfterEnv: ['shadow-upgrade/jest'] };\n");
      assert.equal(jestNeedsSetup(dir, {}, ['jest']), false, 'set in jest.config.js');
    } finally {
      removeDir(dir);
    }
  });

  it('warns when Jest older than 27 runs ES modules', () => {
    const dir = tempDir('jest-esm');
    const installJest = (version: string) => {
      fs.mkdirSync(path.join(dir, 'node_modules', 'jest'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'node_modules', 'jest', 'package.json'), JSON.stringify({ name: 'jest', version }));
    };
    try {
      const esm = ['node --experimental-vm-modules node_modules/.bin/jest'];
      assert.equal(jestEsmUnsupported(dir, esm), undefined, 'Jest not installed: nothing to say');
      installJest('26.6.3');
      assert.match(jestEsmUnsupported(dir, esm) ?? '', /Jest 26\.6\.3 with ES modules .* from Jest 27/);
      assert.equal(jestEsmUnsupported(dir, ['jest --ci']), undefined, 'not ES module mode');
      assert.equal(jestEsmUnsupported(dir, ['node --experimental-vm-modules app.js']), undefined, 'not Jest');
      installJest('27.0.0');
      assert.equal(jestEsmUnsupported(dir, esm), undefined);
    } finally {
      removeDir(dir);
    }
  });

  it("knows Create React App's react-scripts test runs Jest, with its setup in src/setupTests", () => {
    const dir = tempDir('jest-cra');
    try {
      assert.equal(jestNeedsSetup(dir, {}, ['react-scripts test']), true);
      assert.equal(jestNeedsSetup(dir, {}, ['react-scripts build']), false, 'not the tests');
      assert.equal(jestSetupHint(['react-scripts test --watchAll=false']), CRA_JEST_SETUP_HINT);
      assert.equal(jestSetupHint(['jest --ci']), JEST_SETUP_HINT);
      fs.mkdirSync(path.join(dir, 'src'));
      fs.writeFileSync(path.join(dir, 'src', 'setupTests.ts'), "import '@testing-library/jest-dom';\nimport 'shadow-upgrade/jest';\n");
      assert.equal(jestNeedsSetup(dir, {}, ['react-scripts test']), false, 'set in src/setupTests.ts');
    } finally {
      removeDir(dir);
    }
  });

  it('warns when npm test runs Jest without the setup file', () => {
    const manifest = path.join(project, 'package.json');
    const original = fs.readFileSync(manifest, 'utf8');
    try {
      fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), scripts: { test: 'jest --ci' } }));
      assert.ok(summary(doctorChecks(env())).some((line) => line.startsWith('warn: npm test runs Jest: add "setupFilesAfterEnv": ["shadow-upgrade/jest"]')));
    } finally {
      fs.writeFileSync(manifest, original);
    }
  });

  it('warns about it in the checks', () => {
    const manifest = path.join(project, 'package.json');
    const original = fs.readFileSync(manifest, 'utf8');
    try {
      fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), scripts: { test: 'NODE_OPTIONS=--no-warnings vitest run' } }));
      assert.ok(summary(doctorChecks(env())).includes(`warn: the test script sets NODE_OPTIONS, which replaces the recorder's preload: keep the existing value, e.g. NODE_OPTIONS="$NODE_OPTIONS --max-old-space-size=4096"`));
    } finally {
      fs.writeFileSync(manifest, original);
    }
  });

  it('fails when the recordings folder cannot be written', () => {
    fs.writeFileSync(path.join(project, 'blocked'), '');
    const checks = doctorChecks(env({ dir: path.join(project, 'blocked', 'inside') }));
    assert.ok(summary(checks).includes('fail: recordings folder blocked/inside cannot be written: choose another with --dir'));
  });

  it('warns about a missing package.json, lockfile, recordings and git', () => {
    const empty = tempDir('doctor-empty');
    try {
      assert.deepEqual(summary(doctorChecks(env({ cwd: empty, dir: path.join(empty, '.shadow'), git: false }))).slice(3), [
        'warn: no package.json here: record needs --packages, and review needs one at the repository root',
        'warn: no recordings in .shadow yet: run shadow-upgrade record -- <your test command>',
        'warn: not a git work tree: review needs git to compare revisions',
      ]);
    } finally {
      removeDir(empty);
    }
  });

  it('prints the checks as JSON for scripts, with the same exit code', () => {
    const run = (argv: string[]) => {
      const out: string[] = [];
      const ctx: CliContext = { cwd: project, env: {}, color: false, stdout: (t) => out.push(t), stderr: () => undefined };
      return { code: doctorCommand(argv, ctx), json: JSON.parse(out.join('')) as { ready: boolean; checks: DoctorCheck[] } };
    };
    const ready = run(['--json']);
    assert.equal(ready.code, 0);
    assert.equal(ready.json.ready, true);
    assert.deepEqual(Object.keys(ready.json), ['ready', 'checks'], 'only the documented fields');
    assert.ok(ready.json.checks.every((check) => ['ok', 'warn', 'fail'].includes(check.status) && typeof check.message === 'string'));
    fs.writeFileSync(path.join(project, 'blocked'), '');
    const blocked = run(['--json', '--dir', 'blocked/inside']);
    assert.equal(blocked.code, 1);
    assert.equal(blocked.json.ready, false);
    assert.ok(blocked.json.checks.some((check) => check.status === 'fail'));
  });

  it('prints each check with a mark and exits with 1 only when something fails', () => {
    const run = (argv: string[]) => {
      const out: string[] = [];
      const ctx: CliContext = { cwd: project, env: {}, color: false, stdout: (t) => out.push(t), stderr: () => undefined };
      return { code: doctorCommand(argv, ctx), output: out.join('') };
    };
    const ready = run([]);
    assert.equal(ready.code, 0);
    assert.match(ready.output, /^✓ Node \d+\.\d+\.\d+$/m);
    assert.match(ready.output, /^! recorded but no longer a dependency: left-pad/m);
    assert.match(ready.output, /\nReady, with \d+ warnings?\.\n$/);
    fs.writeFileSync(path.join(project, 'blocked'), '');
    const blocked = run(['--dir', 'blocked/inside']);
    assert.equal(blocked.code, 1);
    assert.match(blocked.output, /^✗ recordings folder blocked\/inside cannot be written/m);
    assert.match(blocked.output, /\n1 problem to fix before shadow-upgrade can work here\.\n$/);
  });
});
