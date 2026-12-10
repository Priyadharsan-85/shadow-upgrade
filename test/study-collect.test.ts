import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { runStudy } from '../src/study';
import { collectRecordings, projectFolder, validateProjects, type StudyProject } from '../src/study-collect';
import { fixture, REPLAY_OPTIONS, removeDir, repoRoot, tempDir } from './helpers';

const CLI = path.join(repoRoot, 'dist', 'cli', 'index.js');

describe('collecting the study recordings', () => {
  let origin: string;
  let work: string;
  let commit: string;

  before(() => {
    // A project in a local git repository: an app that formats a date with easydate,
    // committed with its node_modules so nothing has to be installed.
    origin = tempDir('study-origin');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: origin, encoding: 'utf8', stdio: 'pipe' }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    fs.cpSync(fixture('easydate-2'), path.join(origin, 'node_modules', 'easydate'), { recursive: true });
    fs.writeFileSync(path.join(origin, 'package.json'), JSON.stringify({ name: 'shop', private: true, dependencies: { easydate: '^2.0.0' } }));
    fs.writeFileSync(path.join(origin, 'app.js'), "const easydate = require('easydate');\nconsole.log(easydate.format(Date.UTC(2026, 11, 5)));\n");
    // Loads easydate but never calls it, as agenda's tests did with luxon in the first study.
    fs.writeFileSync(path.join(origin, 'load-only.js'), "require('easydate');\n");
    git('add', '-A', '-f');
    git('commit', '-q', '-m', 'before the upgrade');
    commit = git('rev-parse', 'HEAD');
    work = tempDir('study-work');
  });

  after(() => {
    removeDir(origin);
    removeDir(work);
  });

  it('clones, checks out and records each project, and keeps going past failures', () => {
    const projects = validateProjects([
      { name: 'shop: easydate 2 → 3', repo: origin, commit, package: 'easydate', to: '3.0.0', test: 'node app.js && node app.js', install: '' },
      { name: 'missing commit', repo: origin, commit: 'deadbeef', package: 'easydate', to: '3.0.0', test: 'node app.js', install: '' },
      { name: 'nothing recorded', repo: origin, commit, package: 'dayjs', to: '2.0.0', test: 'node app.js', install: '' },
      { name: 'loaded, never called', repo: origin, commit, package: 'easydate', to: '3.0.0', test: 'node load-only.js', install: '' },
    ]);
    const casesFile = path.join(work, 'cases.json');
    const seen: string[] = [];
    const result = collectRecordings(projects, { work, casesFile, cli: CLI, onProject: (project) => seen.push(project.name ?? '') });

    assert.deepEqual(seen, ['shop: easydate 2 → 3', 'missing commit', 'nothing recorded', 'loaded, never called']);
    assert.deepEqual(result.cases, [{ name: 'shop: easydate 2 → 3', pkg: 'easydate', dir: 'shop-easydate-2-3/.shadow', to: '3.0.0' }]);
    assert.ok(fs.existsSync(path.join(work, 'shop-easydate-2-3', '.shadow', 'recordings', 'easydate@2.0.0')));
    assert.deepEqual(
      result.problems.map((problem) => [problem.name, problem.step]),
      [
        ['missing commit', 'checkout'],
        ['nothing recorded', 'record'],
        ['loaded, never called', 'record'],
      ],
    );
    assert.match(result.problems[1]?.message ?? '', /^no calls to dayjs were recorded/);
  });

  it('runs the whole test command under the recorder, even with &&', () => {
    const lines = fs
      .readdirSync(path.join(work, 'shop-easydate-2-3', '.shadow', 'recordings', 'easydate@2.0.0'))
      .filter((file) => file.endsWith('.jsonl'));
    // Two processes ran app.js, and each recorded its own session.
    assert.equal(lines.length, 2);
  });

  it('compares local versions when the projects file names them, all the way to a verdict', async () => {
    const projectsDir = path.join(work, 'projects');
    fs.mkdirSync(projectsDir, { recursive: true });
    fs.cpSync(fixture('easydate-2'), path.join(projectsDir, 'easydate-2'), { recursive: true });
    fs.cpSync(fixture('easydate-3'), path.join(projectsDir, 'easydate-3'), { recursive: true });
    const casesFile = path.join(work, 'local-cases.json');
    const { cases, problems } = collectRecordings(
      validateProjects([{ name: 'local', repo: origin, commit, package: 'easydate', fromDir: 'easydate-2', toDir: 'easydate-3', test: 'node app.js', install: '' }]),
      { work, casesFile, cli: CLI, projectsDir },
    );
    assert.deepEqual(problems, []);
    assert.deepEqual(cases, [{ name: 'local', pkg: 'easydate', dir: 'local/.shadow', fromDir: 'projects/easydate-2', toDir: 'projects/easydate-3' }]);
    const [row] = await runStudy(cases, { base: work, cacheDir: path.join(work, '.cache'), ...REPLAY_OPTIONS });
    assert.equal(row?.verdict, 'review');
    assert.deepEqual(row?.changes, ['easydate.format()']);
  });

  it('runs a setup command with shadow-upgrade linked into the project, and reports one that fails', () => {
    const casesFile = path.join(work, 'setup-cases.json');
    const resolves = `node -e "require.resolve('shadow-upgrade/package.json')"`;
    const { cases, problems } = collectRecordings(
      validateProjects([
        { name: 'with setup', repo: origin, commit, package: 'easydate', to: '3.0.0', test: 'node app.js', install: '', setup: `${resolves} && node -e "require('fs').writeFileSync('setup-ran', '')"` },
        { name: 'setup fails', repo: origin, commit, package: 'easydate', to: '3.0.0', test: 'node app.js', install: '', setup: 'node -e "process.exit(3)"' },
      ]),
      { work, casesFile, cli: CLI },
    );
    assert.deepEqual(cases.map((entry) => entry.name), ['with setup']);
    assert.ok(fs.existsSync(path.join(work, 'with-setup', 'setup-ran')), 'setup ran before recording');
    assert.equal(fs.realpathSync(path.join(work, 'with-setup', 'node_modules', 'shadow-upgrade')), fs.realpathSync(repoRoot));
    assert.deepEqual(problems.map((problem) => [problem.name, problem.step]), [['setup fails', 'setup']]);
  });

  it('checks the projects file', () => {
    assert.throws(() => validateProjects([{ repo: 'r', commit: 'abc1234', package: 'p', to: '1', test: 't', setup: '' }]), /"setup" must be a command/);
    assert.throws(() => validateProjects({}), /JSON array/);
    assert.throws(() => validateProjects([{ repo: 'r', commit: 'abc1234', package: 'p', to: '1' }]), /Project 1 needs "test"/);
    assert.throws(() => validateProjects([{ repo: 'r', commit: 'abc1234', package: 'p', test: 't' }]), /exactly one of "to" and "toDir"/);
    assert.throws(() => validateProjects([{ repo: 'r', commit: 'abc1234', package: 'p', test: 't', to: '2', toDir: 'x' }]), /exactly one of "to" and "toDir"/);
    assert.throws(() => validateProjects([{ repo: 'r', commit: 'main', package: 'p', to: '1', test: 't' }]), /must be a commit hash/);
  });

  it('names project folders safely', () => {
    const project: StudyProject = { repo: 'https://github.com/acme/web-app.git', commit: 'abc1234', package: '@scope/pkg', to: '2', test: 'npm test' };
    assert.equal(projectFolder(project), 'web-app-scope-pkg');
    assert.equal(projectFolder({ ...project, name: '../../etc' }), 'etc');
    assert.equal(projectFolder({ ...project, name: '..' }), 'project', 'never a path out of the work folder');
  });
});
