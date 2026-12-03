import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { AnalyzeOptions, Report, Verdict } from '../src/analyze';
import { reviewCommand } from '../src/cli/commands/review';
import { COMMENT_LIMIT } from '../src/report';
import type { CliContext } from '../src/cli/context';
import { removeDir, tempDir } from './helpers';

/** A report as analyze() would return it, with only what review uses. */
function reportFor(options: AnalyzeOptions, verdict: Verdict): Report {
  const to = options.to.kind === 'npm' ? options.to.spec : 'local';
  const from = options.recordedVersion ?? '?';
  return {
    pkg: options.pkg,
    recordedVersion: from,
    from: { version: from, source: from },
    to: { version: to, source: to },
    verdict,
    totals: { recorded: 1, compared: verdict === 'unknown' ? 0 : 1, same: verdict === 'safe' ? 1 : 0, changed: verdict === 'review' || verdict === 'breaking' ? 1 : 0, minor: 0, noise: 0, unstable: verdict === 'unknown' ? 1 : 0, skipped: 0, unreachable: 0 },
    groups: [],
    warnings: [],
    generatedAt: '2026-11-29T00:00:00.000Z',
    durationMs: 1,
  };
}

/** Stands in for analyze(): a verdict, or an error, per package. */
function fakeAnalyze(outcomes: Record<string, Verdict | Error>) {
  const calls: AnalyzeOptions[] = [];
  const analyze = async (options: AnalyzeOptions): Promise<Report> => {
    calls.push(options);
    const outcome = outcomes[options.pkg];
    if (outcome === undefined) throw new Error(`unexpected check of ${options.pkg}`);
    if (outcome instanceof Error) throw outcome;
    return reportFor(options, outcome);
  };
  return { analyze, calls };
}

describe('review', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const writeProject = (locked: Record<string, string>) => {
    const ranges = { dayjs: '^1.11.0', lodash: '^4.17.0', ms: '^2.0.0', 'left-pad': '1.3.0' };
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'app', dependencies: ranges }));
    const packages = Object.fromEntries(Object.entries(locked).map(([name, version]) => [`node_modules/${name}`, { version }]));
    fs.writeFileSync(path.join(repo, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }));
  };
  const record = (pkg: string, version: string) => {
    const dir = path.join(repo, '.shadow', 'recordings', `${pkg}@${version}`);
    fs.mkdirSync(dir, { recursive: true });
    const call = { v: 1, id: 1, session: 's', pkg, version, target: { kind: 'export', module: pkg, path: ['f'] }, construct: false, async: false, args: [], outcome: { kind: 'return', value: 1 }, replayable: true, exact: true, time: 0 };
    fs.writeFileSync(path.join(dir, 's.jsonl'), `${JSON.stringify(call)}\n`);
  };
  const run = async (argv: string[], outcomes: Record<string, Verdict | Error>, env: NodeJS.ProcessEnv = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const ctx: CliContext = { cwd: repo, env, color: false, stdout: (t) => out.push(t), stderr: (t) => err.push(t) };
    const fake = fakeAnalyze(outcomes);
    const code = await reviewCommand(['--base', 'base', '--head', 'head', ...argv], ctx, { analyze: fake.analyze });
    return { code, stdout: out.join(''), stderr: err.join(''), calls: fake.calls };
  };

  before(() => {
    repo = tempDir('review');
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    writeProject({ dayjs: '1.11.10', lodash: '4.17.20', ms: '2.0.0', 'left-pad': '1.3.0' });
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('tag', 'base');
    // Three upgrades; left-pad stays the same.
    writeProject({ dayjs: '1.11.13', lodash: '4.17.21', ms: '2.1.3', 'left-pad': '1.3.0' });
    git('commit', '-q', '-am', 'upgrade');
    git('tag', 'head');
    // Recordings exist for dayjs and ms only.
    record('dayjs', '1.11.10');
    record('ms', '2.0.0');
  });

  after(() => removeDir(repo));

  it('checks only upgraded dependencies that have recordings, and lists the rest', async () => {
    const result = await run([], { dayjs: 'safe', ms: 'safe' });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(
      result.calls.map((options) => [options.pkg, options.recordedVersion, options.to]),
      [
        ['dayjs', '1.11.10', { kind: 'npm', spec: '1.11.13' }],
        ['ms', '2.0.0', { kind: 'npm', spec: '2.1.3' }],
      ],
    );
    assert.match(result.stderr, /3 upgraded dependencies, 2 with recordings/);
    assert.match(result.stdout, /<details><summary>1 upgraded dependency has no recordings<\/summary>/);
    assert.match(result.stdout, /- `lodash` 4\.17\.20 → 4\.17\.21/);
    assert.doesNotMatch(result.stdout, /left-pad/);
  });

  it('reports a check that failed, warns, and fails only with --fail-on changed', async () => {
    const outcomes = { dayjs: 'safe' as const, ms: new Error('npm install ms@2.1.3 failed\nnpm ERR! code E404') };
    const result = await run([], outcomes);
    assert.equal(result.code, 0, 'the default level only warns');
    assert.match(result.stdout, /### `ms` 2\.0\.0 → 2\.1\.3\n\n⚠️ Could not check this upgrade: npm install ms@2\.1\.3 failed\n/);
    assert.doesNotMatch(result.stdout, /npm ERR!/, 'only the first line of the error goes into the comment');
    assert.match(result.stderr, /shadow-upgrade: warning: ms 2\.0\.0 → 2\.1\.3 was not verified: the check failed \(npm install ms@2\.1\.3 failed\)\./);

    assert.equal((await run(['--fail-on', 'changed'], outcomes)).code, 1);
    assert.equal((await run(['--fail-on', 'never'], outcomes)).code, 0);
    const inActions = await run([], outcomes, { GITHUB_ACTIONS: 'true' });
    assert.match(inActions.stderr, /^::warning title=Shadow Upgrade::ms 2\.0\.0 → 2\.1\.3 was not verified/m);
  });

  it('warns about an upgrade that could not be verified', async () => {
    const result = await run([], { dayjs: 'unknown', ms: 'safe' });
    assert.equal(result.code, 0);
    assert.match(result.stderr, /warning: dayjs 1\.11\.10 → 1\.11\.13 was not verified: none of the 1 recorded calls could be compared/);
    assert.equal((await run(['--fail-on', 'changed'], { dayjs: 'unknown', ms: 'safe' })).code, 1);
  });

  it('fails when any upgrade reaches the --fail-on level', async () => {
    const cases: [Record<string, Verdict>, string, number][] = [
      [{ dayjs: 'safe', ms: 'safe' }, 'breaking', 0],
      [{ dayjs: 'review', ms: 'safe' }, 'breaking', 0],
      [{ dayjs: 'review', ms: 'safe' }, 'changed', 1],
      [{ dayjs: 'safe', ms: 'breaking' }, 'breaking', 1],
      [{ dayjs: 'safe', ms: 'breaking' }, 'never', 0],
    ];
    for (const [outcomes, failOn, expected] of cases) {
      const result = await run(['--fail-on', failOn], outcomes);
      assert.equal(result.code, expected, `${JSON.stringify(outcomes)} with --fail-on ${failOn}`);
    }
  });

  it('writes JSON with the upgrades, the unrecorded ones and each result', async () => {
    const result = await run(['--format', 'json'], { dayjs: 'review', ms: new Error('install failed') });
    const json = JSON.parse(result.stdout) as {
      schemaVersion: number;
      tool: { name: string };
      changes: { name: string }[];
      unrecorded: { name: string }[];
      results: { pkg?: string; verdict?: string; name?: string; error?: string }[];
    };
    assert.deepEqual(Object.keys(json).slice(0, 2), ['schemaVersion', 'tool']);
    assert.equal(json.schemaVersion, 1);
    assert.equal(json.tool.name, 'shadow-upgrade');
    assert.deepEqual(json.changes.map((change) => change.name), ['dayjs', 'lodash', 'ms']);
    assert.deepEqual(json.unrecorded.map((change) => change.name), ['lodash']);
    assert.equal(json.results[0]?.pkg, 'dayjs');
    assert.equal(json.results[0]?.verdict, 'review');
    assert.deepEqual(json.results[1], { name: 'ms', from: '2.0.0', to: '2.1.3', error: 'install failed' });
  });

  it('writes the JSON report next to the Markdown one with --json-output', async () => {
    const result = await run(['--output', 'out/report.md', '--json-output', 'out/report.json'], { dayjs: 'review', ms: 'safe' });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(fs.readFileSync(path.join(repo, 'out', 'report.md'), 'utf8'), /## Shadow Upgrade/);
    const json = JSON.parse(fs.readFileSync(path.join(repo, 'out', 'report.json'), 'utf8')) as { schemaVersion: number; results: { pkg: string; verdict: string }[] };
    assert.equal(json.schemaVersion, 1);
    assert.deepEqual(json.results.map((item) => `${item.pkg}:${item.verdict}`), ['dayjs:review', 'ms:safe']);
    assert.match(result.stderr, /JSON report written to .*report\.json/);
  });

  it('replays sandboxed unless --no-sandbox is given', async () => {
    const sandboxed = await run([], { dayjs: 'safe', ms: 'safe' });
    assert.deepEqual(sandboxed.calls.map((options) => options.sandbox), [undefined, undefined], 'default: the sandbox is on');
    const open = await run(['--no-sandbox'], { dayjs: 'safe', ms: 'safe' });
    assert.deepEqual(open.calls.map((options) => options.sandbox), [false, false]);
  });

  it('refuses a remote model for --explain before checking anything', async () => {
    await assert.rejects(run(['--explain', '--explain-url', 'https://models.example.com'], { dayjs: 'review', ms: 'review' }), /must run on this machine/);
  });

  it('keeps the full report in the job summary when the comment has to be shortened', async () => {
    const out: string[] = [];
    const ctx: CliContext = { cwd: repo, env: {}, color: false, stdout: (t) => out.push(t), stderr: () => undefined };
    // A report with 1,000 minor differences: too long for a comment, fine for a job summary.
    const analyze = async (options: AnalyzeOptions): Promise<Report> => ({
      ...reportFor(options, 'review'),
      groups: Array.from({ length: 1000 }, (_, i) => ({ label: `${options.pkg}.field${i}`, severity: 'info' as const, summary: `\`$.field${i}\` is new (${'y'.repeat(80)}).`, calls: 1, callsites: [], examples: [], diffs: [] })),
    });
    const code = await reviewCommand(['--base', 'base', '--head', 'head', '--summary-output', 'summary.md'], ctx, { analyze });
    assert.equal(code, 0);
    const comment = out.join('');
    const summary = fs.readFileSync(path.join(repo, 'summary.md'), 'utf8');
    assert.ok(comment.length <= COMMENT_LIMIT, String(comment.length));
    assert.match(comment, /✂️ Shortened to fit a pull request comment\. The full report is in the job summary of this workflow run\./);
    assert.ok(summary.length > COMMENT_LIMIT, 'the job summary is not shortened to the comment limit');
    assert.doesNotMatch(summary, /Shortened/);
    assert.match(summary, /dayjs\.field999/);
  });

  it('annotates the changed call sites in GitHub Actions only', async () => {
    const analyze = async (options: AnalyzeOptions): Promise<Report> => ({
      ...reportFor(options, 'breaking'),
      groups: [{ label: `${options.pkg}.format()`, severity: 'breaking', summary: 'Used to return a value; now throws an error.', calls: 2, callsites: [{ site: 'src/invoice.js:5', calls: 2 }], examples: [], diffs: [] }],
    });
    const runWith = async (env: NodeJS.ProcessEnv) => {
      const err: string[] = [];
      const ctx: CliContext = { cwd: repo, env, color: false, stdout: () => undefined, stderr: (t) => err.push(t) };
      await reviewCommand(['--base', 'base', '--head', 'head', '--fail-on', 'never'], ctx, { analyze });
      return err.join('');
    };
    const inActions = await runWith({ GITHUB_ACTIONS: 'true' });
    assert.match(inActions, /^::error file=src\/invoice\.js,line=5,title=Shadow Upgrade%3A dayjs\.format\(\) \(dayjs 1\.11\.10 → 1\.11\.13\)::Used to return a value; now throws an error\.$/m);
    assert.match(inActions, /^::error file=src\/invoice\.js,line=5,title=Shadow Upgrade%3A ms\.format\(\)/m);
    assert.doesNotMatch(await runWith({}), /::error/);
  });

  it('says so when no upgraded dependency has recordings', async () => {
    const result = await run(['--dir', 'no-recordings-here'], {});
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(result.calls, []);
    assert.match(result.stdout, /No upgraded dependency has recordings, so nothing was replayed\./);
    assert.match(result.stdout, /3 upgraded dependencies have no recordings/);
  });
});

describe('review in a workspace project', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const writeJson = (file: string, value: unknown) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), JSON.stringify(value));
  };
  const lock = (dayjs: string, lodash: string) => ({
    lockfileVersion: 3,
    packages: { 'node_modules/dayjs': { version: dayjs }, 'node_modules/lodash': { version: lodash } },
  });

  before(() => {
    repo = tempDir('review-workspaces');
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    writeJson('package.json', { name: 'mono', private: true, workspaces: ['packages/*'] });
    writeJson('packages/web/package.json', { name: 'web', dependencies: { dayjs: '^1.11.0' } });
    // A folder name is chosen by whoever opens the pull request.
    writeJson('packages/x`y/package.json', { name: 'odd', dependencies: { lodash: '^4.17.0' } });
    writeJson('package-lock.json', lock('1.11.10', '4.17.20'));
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('tag', 'base');
    writeJson('package-lock.json', lock('1.11.13', '4.17.21'));
    git('commit', '-q', '-am', 'upgrade');
    git('tag', 'head');
    const dir = path.join(repo, '.shadow', 'recordings', 'dayjs@1.11.10');
    fs.mkdirSync(dir, { recursive: true });
    const call = { v: 1, id: 1, session: 's', pkg: 'dayjs', version: '1.11.10', target: { kind: 'export', module: 'dayjs', path: ['f'] }, construct: false, async: false, args: [], outcome: { kind: 'return', value: 1 }, replayable: true, exact: true, time: 0 };
    fs.writeFileSync(path.join(dir, 's.jsonl'), `${JSON.stringify(call)}\n`);
  });

  after(() => removeDir(repo));

  it("checks workspace packages' dependencies and says where each upgrade is", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const ctx: CliContext = { cwd: repo, env: {}, color: false, stdout: (t) => out.push(t), stderr: (t) => err.push(t) };
    const fake = fakeAnalyze({ dayjs: 'safe' });
    const code = await reviewCommand(['--base', 'base', '--head', 'head'], ctx, { analyze: fake.analyze });
    assert.equal(code, 0, err.join(''));
    assert.deepEqual(fake.calls.map((options) => [options.pkg, options.recordedVersion]), [['dayjs', '1.11.10']]);
    assert.match(err.join(''), /checking dayjs 1\.11\.10 → 1\.11\.13 \(in packages\/web\)/);
    assert.match(out.join(''), /- `lodash` 4\.17\.20 → 4\.17\.21 \(in `` packages\/x`y ``\)/);
  });
});

describe('review with one package at two versions', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const writeJson = (file: string, value: unknown) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), JSON.stringify(value));
  };
  // packages/legacy keeps its own copy of dayjs 1.10; the others share the hoisted 1.11.
  const lock = (hoisted: string, legacy: string) => ({
    lockfileVersion: 3,
    packages: { 'node_modules/dayjs': { version: hoisted }, 'packages/legacy/node_modules/dayjs': { version: legacy } },
  });
  const record = (version: string) => {
    const dir = path.join(repo, '.shadow', 'recordings', `dayjs@${version}`);
    fs.mkdirSync(dir, { recursive: true });
    const call = { v: 1, id: 1, session: 's', pkg: 'dayjs', version, target: { kind: 'export', module: 'dayjs', path: ['f'] }, construct: false, async: false, args: [], outcome: { kind: 'return', value: 1 }, replayable: true, exact: true, time: 0 };
    fs.writeFileSync(path.join(dir, 's.jsonl'), `${JSON.stringify(call)}\n`);
  };

  before(() => {
    repo = tempDir('review-two-versions');
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    writeJson('package.json', { name: 'mono', private: true, workspaces: ['packages/*'] });
    writeJson('packages/web/package.json', { name: 'web', dependencies: { dayjs: '^1.11.0' } });
    writeJson('packages/api/package.json', { name: 'api', dependencies: { dayjs: '^1.11.0' } });
    writeJson('packages/legacy/package.json', { name: 'legacy', dependencies: { dayjs: '~1.10.0' } });
    writeJson('package-lock.json', lock('1.11.10', '1.10.7'));
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('tag', 'base');
    writeJson('package-lock.json', lock('1.11.13', '1.10.8'));
    git('commit', '-q', '-am', 'upgrade both copies of dayjs');
    git('tag', 'head');
    record('1.10.7');
    record('1.11.10');
  });

  after(() => removeDir(repo));

  it('checks each upgrade against the recording of its own version, and lists workspaces in JSON', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const ctx: CliContext = { cwd: repo, env: {}, color: false, stdout: (t) => out.push(t), stderr: (t) => err.push(t) };
    const fake = fakeAnalyze({ dayjs: 'safe' });
    const code = await reviewCommand(['--base', 'base', '--head', 'head', '--format', 'json'], ctx, { analyze: fake.analyze });
    assert.equal(code, 0, err.join(''));
    assert.deepEqual(
      fake.calls.map((options) => [options.recordedVersion, options.to]),
      [
        ['1.10.7', { kind: 'npm', spec: '1.10.8' }],
        ['1.11.10', { kind: 'npm', spec: '1.11.13' }],
      ],
    );
    assert.match(err.join(''), /2 upgraded dependencies, 2 with recordings/);
    const json = JSON.parse(out.join('')) as { changes: { name: string; from: string; to: string; workspaces?: string[] }[] };
    assert.deepEqual(json.changes, [
      { name: 'dayjs', from: '1.10.7', to: '1.10.8', workspaces: ['packages/legacy'] },
      { name: 'dayjs', from: '1.11.10', to: '1.11.13', workspaces: ['packages/api', 'packages/web'] },
    ]);
  });
});
