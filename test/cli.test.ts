import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import Module from 'node:module';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { commandLine, noCallsHint, TROUBLESHOOTING_URL, withRequire } from '../src/cli/commands/record';
import { main } from '../src/cli/index';
import { parseExplain, parseFailOn, parseSampleRate, shouldFail, sourceFromFlags, unverifiedWarning, UsageError, type CliContext } from '../src/cli/context';
import { fixture, REPLAY_OPTIONS, removeDir, repoRoot, tempDir } from './helpers';

const CLI = path.join(repoRoot, 'dist', 'cli', 'index.js');
const execFileAsync = promisify(execFile);

const APP = `'use strict';
const easydate = require('easydate');

function invoiceDate(ms) {
  return easydate.format(ms);
}

function trackingDate(ms) {
  return easydate(ms).add(2).format();
}

const DEC_5 = Date.UTC(2026, 11, 5);
for (let i = 0; i < 3; i++) console.log('invoice', invoiceDate(DEC_5 + i * 86400000));
console.log('tracking', trackingDate(DEC_5));
console.log('checkout', easydate.format(DEC_5, 'DD/MM/YYYY'));
`;

function cli(args: string[], cwd: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
  delete env.NODE_OPTIONS;
  delete env.GITHUB_ACTIONS; // same output locally and in CI (no ::warning annotations)
  // On Node 20 there is no sandbox, and check refuses to replay without one unless asked.
  const replayArgs = args[0] === 'check' && REPLAY_OPTIONS.sandbox === false ? ['--no-sandbox'] : [];
  return spawnSync(process.execPath, [CLI, ...args, ...replayArgs], { cwd, env, encoding: 'utf8' });
}

describe('CLI end to end', () => {
  let app: string;
  let cache: string;

  before(() => {
    app = tempDir('app');
    cache = tempDir('cli-cache');
    fs.cpSync(fixture('easydate-2'), path.join(app, 'node_modules', 'easydate'), { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'quickcart', private: true, dependencies: { easydate: '^2.0.0' } }));
    fs.writeFileSync(path.join(app, 'app.js'), APP);
  });

  after(() => {
    removeDir(app);
    removeDir(cache);
  });

  it('records the app without changing what it does', () => {
    const result = cli(['record', '--', 'node', 'app.js'], app);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /invoice 05\/12\/2026/);
    assert.match(result.stdout, /tracking 07\/12\/2026/);
    assert.match(result.stderr, /easydate@2\.0\.0: 7 calls \(7 replayable\) in 1 session/);
    assert.match(result.stderr, /next, check an upgrade: shadow-upgrade check easydate --to <version>\n/);
  });

  it('lists recordings', () => {
    const result = cli(['stats'], app);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /easydate@2\.0\.0\s+7\s+100%\s+1/);
  });

  it('finds the silent breaking change and points at the app code', () => {
    const result = cli(
      ['check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3'), '--format', 'markdown', '--output', 'report.md', '--cache-dir', cache, '--fail-on', 'changed'],
      app,
    );
    assert.equal(result.status, 1, `expected exit code 1 for a changed upgrade\n${result.stderr}`);
    assert.match(result.stdout, /REVIEW/);
    const report = fs.readFileSync(path.join(app, 'report.md'), 'utf8');
    assert.match(report, /`easydate\.format\(\)` · changed/);
    assert.match(report, /"05\/12\/2026" → "12\/05\/2026"/);
    assert.match(report, /`app\.js:5` \(3\)/);
    assert.match(report, /`easydate\(\)\.add\(\)\.format\(\)` · changed/);
    assert.match(report, /`app\.js:9` \(1\)/);
    assert.doesNotMatch(report, /app\.js:15/, 'the explicit format call is unaffected');
  });

  it("quotes the new version's changelog next to each change", () => {
    const result = cli(['check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3'), '--cache-dir', cache, '--format', 'markdown'], app);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes('- **The changelog says:**\n  - 3.0.0: `` `format()` now defaults to the US order, `MM/DD/YYYY`. Pass a pattern to keep the old order. ``'), result.stdout);
    assert.match(result.stdout, /<summary>What CHANGELOG\.md says from 2\.0\.0 to 3\.0\.0<\/summary>/);
    assert.doesNotMatch(result.stdout, /First release/, 'entries up to the old version are left out');
    const text = cli(['check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3'), '--cache-dir', cache], app);
    assert.match(text.stdout, /changelog 3\.0\.0: `format\(\)` now defaults to the US order/);
  });

  it('writes a Markdown and a JSON report in one check with --json-output', () => {
    const result = cli(
      ['check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3'), '--cache-dir', cache, '--format', 'markdown', '--output', 'both.md', '--json-output', 'out/both.json', '--calls'],
      app,
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(fs.readFileSync(path.join(app, 'both.md'), 'utf8'), /Shadow Upgrade: `easydate` 2\.0\.0 → 3\.0\.0/);
    const json = JSON.parse(fs.readFileSync(path.join(app, 'out', 'both.json'), 'utf8')) as { schemaVersion: number; pkg: string; verdict: string; calls?: unknown[] };
    assert.equal(json.schemaVersion, 1);
    assert.equal(json.pkg, 'easydate');
    assert.equal(json.verdict, 'review');
    assert.ok(json.calls && json.calls.length > 0, '--calls applies to the JSON file');
    assert.match(result.stderr, /JSON report written to .*both\.json/);
  });

  it('explains changes with a local model when asked to', async () => {
    const prompts: string[] = [];
    const server = http.createServer((req, res) => {
      let data = '';
      req.on('data', (chunk: Buffer) => (data += chunk.toString()));
      req.on('end', () => {
        prompts.push(String((JSON.parse(data) as { prompt?: unknown }).prompt));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ response: 'The 3.0.0 changelog says format() now defaults to MM/DD/YYYY.' }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = (server.address() as AddressInfo).port;
      // Run the CLI asynchronously: a synchronous child would block this test's server.
      const { stdout } = await execFileAsync(
        process.execPath,
        [CLI, 'check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3'), '--cache-dir', cache, '--format', 'markdown', '--explain', '--explain-url', `http://127.0.0.1:${port}`, ...(REPLAY_OPTIONS.sandbox === false ? ['--no-sandbox'] : [])],
        { cwd: app, env: { ...process.env, NO_COLOR: '1', NODE_OPTIONS: '', GITHUB_ACTIONS: '' } },
      );
      assert.ok(prompts.length >= 1 && prompts.every((prompt) => prompt.includes('easydate')), 'one prompt per important change');
      assert.match(stdout, /- \*\*A local model's guess \(may be wrong\):\*\* `The 3\.0\.0 changelog says format\(\) now defaults to MM\/DD\/YYYY\.`/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('refuses --explain with a remote model before replaying anything', () => {
    const result = cli(['check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3'), '--explain', '--explain-url', 'https://models.example.com'], app);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /must run on this machine/);
    assert.doesNotMatch(result.stderr, /replaying/, 'stopped before any work');
  });

  it('lists every call with what it did on each version in JSON', () => {
    const result = cli(['check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3'), '--cache-dir', cache, '--format', 'json', '--calls'], app);
    assert.equal(result.status, 0, result.stderr);
    type Call = { label: string; call: string; status: string; callsite?: string; before?: unknown; after?: unknown };
    const calls = (JSON.parse(result.stdout) as { calls: Call[] }).calls;
    const invoice = calls.find((c) => c.label === 'easydate.format()' && c.status === 'changed');
    assert.deepEqual(invoice && { call: invoice.call, before: invoice.before, after: invoice.after, callsite: invoice.callsite }, {
      call: `easydate.format(${Date.UTC(2026, 11, 5)})`,
      before: { kind: 'return', value: '05/12/2026' },
      after: { kind: 'return', value: '12/05/2026' },
      callsite: 'app.js:5',
    });
    // A "same" verdict can be checked by eye: both versions returned this value.
    const checkout = calls.find((c) => c.call.includes('"DD/MM/YYYY"'));
    assert.equal(checkout?.status, 'same');
    assert.deepEqual(checkout?.before, { kind: 'return', value: '05/12/2026' });
    assert.deepEqual(checkout?.after, checkout?.before);
    assert.equal(calls.find((c) => c.label === 'easydate().add()')?.call, `easydate(${Date.UTC(2026, 11, 5)}).add(2)`, 'chains are written out');
  });

  it('passes with the default --fail-on breaking when nothing breaks', () => {
    const result = cli(['check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3'), '--cache-dir', cache, '--format', 'json'], app);
    assert.equal(result.status, 0, result.stderr);
    const json = JSON.parse(result.stdout);
    assert.equal(json.verdict, 'review');
    assert.equal(json.totals.changed, 4);
    assert.equal(json.totals.same, 3);
  });

  it('cleans recordings', () => {
    assert.equal(cli(['clean'], app).status, 0);
    assert.match(cli(['stats'], app).stdout, /No recordings/);
  });

  it('exits with code 2 and a hint on usage errors', () => {
    const result = cli(['check'], app);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Which package\?/);
  });
});

describe('CLI helpers', () => {
  const ctx = (): CliContext & { out: string[]; err: string[] } => {
    const out: string[] = [];
    const err: string[] = [];
    return { cwd: process.cwd(), env: {}, color: false, stdout: (t) => out.push(t), stderr: (t) => err.push(t), out, err };
  };

  it('prints help and version', async () => {
    const c = ctx();
    assert.equal(await main(['--help'], c), 0);
    assert.match(c.out.join(''), /Commands:/);
    const v = ctx();
    assert.equal(await main(['--version'], v), 0);
    assert.match(v.out.join(''), /^\d+\.\d+\.\d+\n$/);
  });

  it('rejects unknown commands and flags', async () => {
    const c = ctx();
    assert.equal(await main(['nope'], c), 2);
    assert.match(c.err.join(''), /Unknown command "nope"/);
    const f = ctx();
    assert.equal(await main(['check', 'x', '--bogus'], f), 2);
    assert.match(f.err.join(''), /bogus/);
  });

  it('adds the preload script to NODE_OPTIONS with forward slashes', () => {
    assert.equal(withRequire(undefined, 'C:\\a b\\register.js'), '--require "C:/a b/register.js"');
    assert.equal(withRequire('--max-old-space-size=4096', '/x/register.js'), '--max-old-space-size=4096 --require "/x/register.js"');
  });

  it('explains why nothing was recorded, for the running Node', () => {
    assert.match(noCallsHint(true), /require\(\) or import/);
    assert.match(noCallsHint(false), /import are recorded only on Node 22\.15 or newer/);
    assert.match(TROUBLESHOOTING_URL, /\/docs\/troubleshooting\.md#no-calls-were-recorded$/);
  });

  it('builds command lines', () => {
    assert.equal(commandLine(['npm test']), 'npm test');
    assert.equal(commandLine(['node', 'app.js']), 'node app.js');
  });

  it('parses sources and failure levels', () => {
    assert.deepEqual(sourceFromFlags('to', '3.0.0', undefined, '/'), { kind: 'npm', spec: '3.0.0' });
    assert.throws(() => sourceFromFlags('to', '3.0.0', 'dir', '/'), UsageError);
    assert.equal(sourceFromFlags('to', undefined, undefined, '/'), undefined);
    assert.throws(() => parseFailOn('sometimes'), UsageError);
    assert.equal(shouldFail('review', 'breaking'), false);
    assert.equal(shouldFail('review', 'changed'), true);
    assert.equal(shouldFail('breaking', 'never'), false);
  });

  it('parses --explain and refuses a model that is not on this machine', () => {
    assert.equal(parseExplain({}, {}), undefined, 'off by default');
    assert.deepEqual(parseExplain({ explain: true }, {}), {});
    assert.deepEqual(parseExplain({ explain: true, 'explain-model': 'qwen2.5' }, { SHADOW_OLLAMA_URL: 'http://localhost:9999' }), { url: 'http://localhost:9999', model: 'qwen2.5' });
    assert.throws(() => parseExplain({ explain: true, 'explain-url': 'https://api.example.com' }, {}), /must run on this machine/);
    assert.throws(() => parseExplain({ explain: true }, { SHADOW_OLLAMA_URL: 'http://10.1.2.3:11434' }), UsageError);
    assert.throws(() => parseExplain({ 'explain-model': 'x' }, {}), /need --explain/);
  });

  it('parses sample rates as fractions or percentages', () => {
    assert.equal(parseSampleRate(undefined), undefined);
    assert.equal(parseSampleRate('0.05'), 0.05);
    assert.equal(parseSampleRate('5%'), 0.05);
    assert.equal(parseSampleRate('100%'), 1);
    for (const bad of ['0', '0%', '%', '', '1.5', '150%', 'half']) assert.throws(() => parseSampleRate(bad), UsageError, bad);
  });

  it('treats an unverified upgrade as failing only at the strict level', () => {
    assert.equal(shouldFail('unknown', 'breaking'), false);
    assert.equal(shouldFail('unknown', 'changed'), true);
    assert.equal(shouldFail('unknown', 'never'), false);
    assert.equal(shouldFail('safe', 'changed'), false);
  });

  it('warns about unverified upgrades, as an annotation inside GitHub Actions', () => {
    assert.equal(
      unverifiedWarning('x 1.0.0 → 2.0.0', 'because', {}),
      'shadow-upgrade: warning: x 1.0.0 → 2.0.0 was not verified: because. Use --fail-on changed to fail in this case.\n',
    );
    assert.match(unverifiedWarning('x', 'because', { GITHUB_ACTIONS: 'true' }), /^::warning title=Shadow Upgrade::x was not verified: because\./);
  });
});

describe('CLI on a changed constant', () => {
  let app: string;
  let cache: string;

  before(() => {
    app = tempDir('app-constant');
    cache = tempDir('cli-cache-constant');
    fs.cpSync(fixture('easydate-2'), path.join(app, 'node_modules', 'easydate'), { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'settings-page', private: true, dependencies: { easydate: '^2.0.0' } }));
    // The app never calls a function that changed: it only shows the library's default format.
    fs.writeFileSync(path.join(app, 'app.js'), `const easydate = require('easydate');\nconsole.log('Dates are shown as', easydate.DEFAULT_FORMAT);\n`);
    assert.equal(cli(['record', '--', 'node', 'app.js'], app).status, 0);
  });

  after(() => {
    removeDir(app);
    removeDir(cache);
  });

  it('reports the changed value and where the app read it', () => {
    const result = cli(['check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3'), '--cache-dir', cache, '--format', 'markdown', '--output', 'report.md'], app);
    assert.equal(result.status, 0, result.stderr);
    const report = fs.readFileSync(path.join(app, 'report.md'), 'utf8');
    assert.match(report, /`easydate\.DEFAULT_FORMAT` · changed/);
    assert.match(report, /The value changed: "DD\/MM\/YYYY" → "MM\/DD\/YYYY"\./);
    assert.match(report, /`app\.js:2` \(1\)/);
  });
});

describe('CLI on a call that takes a callback', () => {
  let app: string;
  let cache: string;

  before(() => {
    app = tempDir('app-callback');
    cache = tempDir('cli-cache-callback');
    fs.cpSync(fixture('easydate-2'), path.join(app, 'node_modules', 'easydate'), { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'orders', private: true, dependencies: { easydate: '^2.0.0' } }));
    const orders = `[{ id: 'b', at: ${Date.UTC(2026, 11, 2)} }, { id: 'a', at: ${Date.UTC(2026, 11, 1)} }]`;
    fs.writeFileSync(path.join(app, 'app.js'), `const easydate = require('easydate');\nconst oldestFirst = easydate.sortBy(${orders}, (order) => order.at);\nconsole.log(oldestFirst.map((o) => o.id).join(','));\n`);
    const recorded = cli(['record', '--', 'node', 'app.js'], app);
    assert.equal(recorded.status, 0, recorded.stderr);
    assert.match(recorded.stdout, /^a,b$/m, 'the app behaves the same while recorded');
  });

  after(() => {
    removeDir(app);
    removeDir(cache);
  });

  it('replays it and reports the new order', () => {
    const result = cli(['check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3'), '--cache-dir', cache, '--format', 'markdown', '--output', 'report.md'], app);
    assert.equal(result.status, 0, result.stderr);
    const report = fs.readFileSync(path.join(app, 'report.md'), 'utf8');
    assert.match(report, /`easydate\.sortBy\(\)` · changed/);
    assert.match(report, /2\.0\.0: \[\{ id: "a".*\n {2}3\.0\.0: \[\{ id: "b"/, 'oldest first before, newest first after');
    assert.match(report, /`app\.js:2` \(1\)/);
    assert.match(report, /\| 1 \| 0 \| 1 \| 0 \| 0 \|/, 'compared, not skipped');
  });
});

describe('CLI on an ES module app', () => {
  // import is recorded where Node has synchronous module hooks (22.15+, 23.5+).
  const supported = typeof (Module as unknown as { registerHooks?: unknown }).registerHooks === 'function';
  let app: string;
  let recorded: ReturnType<typeof cli>;

  before(() => {
    if (!supported) return;
    app = tempDir('app-esm');
    fs.cpSync(fixture('easydate-2'), path.join(app, 'node_modules', 'easydate'), { recursive: true });
    fs.cpSync(fixture('tinyslug-1'), path.join(app, 'node_modules', 'tinyslug'), { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'esm-app', type: 'module', private: true, dependencies: { easydate: '^2.0.0', tinyslug: '^1.0.0' } }));
    fs.writeFileSync(
      path.join(app, 'app.js'),
      [
        "import easydate from 'easydate';", // a CommonJS package
        "import slug, { words, SEPARATOR } from 'tinyslug';", // an ES module package
        "import { createRequire } from 'node:module';",
        'const require = createRequire(import.meta.url);',
        "console.log(easydate.format(0), easydate(0).add(1).format(), slug('Hello World'), words('A b').length, SEPARATOR, require('easydate').format(0));",
        '',
      ].join('\n'),
    );
    recorded = cli(['record', '--', 'node', 'app.js'], app);
  });

  after(() => {
    if (app) removeDir(app);
  });

  it('records imports from application code without changing what the app does', (t) => {
    if (!supported) return t.skip('this Node has no synchronous module hooks');
    assert.equal(recorded.status, 0, recorded.stderr);
    assert.match(recorded.stdout, /^01\/01\/1970 02\/01\/1970 hello-world 2 - 01\/01\/1970$/m);
    assert.match(recorded.stderr, /easydate@2\.0\.0: 4 calls/, 'import and require of the same package, recorded once each');
    assert.match(recorded.stderr, /tinyslug@1\.0\.0: 2 calls/, 'the default and the named function; the constant is bound at import time');
  });

  it('checks an ES module package and points at the importing line', (t) => {
    if (!supported) return t.skip('this Node has no synchronous module hooks');
    const cache = tempDir('cli-cache-esm');
    try {
      const result = cli(['check', 'tinyslug', '--from-dir', fixture('tinyslug-1'), '--to-dir', fixture('tinyslug-2'), '--cache-dir', cache, '--format', 'markdown', '--output', 'report.md'], app);
      assert.equal(result.status, 0, result.stderr);
      const report = fs.readFileSync(path.join(app, 'report.md'), 'utf8');
      assert.match(report, /`tinyslug\(\)` · changed/, 'the default export is labelled like a call on the package');
      assert.match(report, /The return value changed: "hello-world" → "hello_world"\./);
      assert.match(report, /`app\.js:5` \(1\)/);
      assert.match(report, /\| 2 \| 1 \| 1 \| 0 \| 0 \|/, 'words() is compared and unchanged');
    } finally {
      removeDir(cache);
    }
  });
});

describe('CLI on a library that now calls a callback differently', () => {
  let app: string;
  let cache: string;

  before(() => {
    app = tempDir('app-callback-args');
    cache = tempDir('cli-cache-callback-args');
    fs.cpSync(fixture('easydate-2'), path.join(app, 'node_modules', 'easydate'), { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'calendar', private: true, dependencies: { easydate: '^2.0.0' } }));
    // The app keys a lookup by the label easydate passes to its callback.
    fs.writeFileSync(
      path.join(app, 'app.js'),
      `const easydate = require('easydate');\nconst holidays = { '25/12/2026': 'Christmas' };\nconsole.log(easydate.eachDay(${Date.UTC(2026, 11, 24)}, 2, (label) => holidays[label] ?? 'working day'));\n`,
    );
    const recorded = cli(['record', '--', 'node', 'app.js'], app);
    assert.equal(recorded.status, 0, recorded.stderr);
  });

  after(() => {
    removeDir(app);
    removeDir(cache);
  });

  it('reports the new arguments instead of quietly skipping the call', () => {
    const result = cli(['check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3'), '--cache-dir', cache, '--format', 'markdown', '--output', 'report.md'], app);
    assert.equal(result.status, 0, result.stderr);
    const report = fs.readFileSync(path.join(app, 'report.md'), 'utf8');
    assert.match(report, /`easydate\.eachDay\(\)` · changed/);
    assert.match(report, /The new version calls the callback with other arguments than the old version did\. `args\[0\]` changed: "24\/12\/2026" → "12\/24\/2026"\./);
    assert.match(report, /3\.0\.0: calls the callback with \("12\/24\/2026"\)/);
    assert.match(report, /\| 1 \| 0 \| 1 \| 0 \| 0 \|/, 'changed, not "not replayed"');
  });
});

describe('CLI on an upgrade that cannot be verified', () => {
  let app: string;
  let cache: string;
  const check = (...extra: string[]) =>
    cli(['check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3'), '--cache-dir', cache, ...extra], app);

  before(() => {
    app = tempDir('app-unknown');
    cache = tempDir('cli-cache-unknown');
    fs.cpSync(fixture('easydate-2'), path.join(app, 'node_modules', 'easydate'), { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'only-random', private: true, dependencies: { easydate: '^2.0.0' } }));
    // randomId() gives a different result on every run, so every call is unstable.
    fs.writeFileSync(path.join(app, 'app.js'), `const easydate = require('easydate');\nfor (let i = 0; i < 3; i++) console.log(easydate.randomId());\n`);
    assert.equal(cli(['record', '--', 'node', 'app.js'], app).status, 0);
  });

  after(() => {
    removeDir(app);
    removeDir(cache);
  });

  it('passes by default but says the upgrade was not verified', () => {
    const result = check();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /UNKNOWN/);
    assert.match(result.stderr, /warning: easydate 2\.0\.0 → 3\.0\.0 was not verified: none of the 3 recorded calls could be compared on both versions \(3 unstable, 0 not replayed\)/);
  });

  it('fails with --fail-on changed', () => {
    assert.equal(check('--fail-on', 'changed').status, 1);
  });
});

describe('recording a package that only another package loads', () => {
  let app: string;

  before(() => {
    app = tempDir('wrapped');
    fs.cpSync(fixture('easydate-2'), path.join(app, 'node_modules', 'easydate'), { recursive: true });
    const wrapper = path.join(app, 'node_modules', 'wrapper');
    fs.mkdirSync(wrapper, { recursive: true });
    fs.writeFileSync(path.join(wrapper, 'package.json'), JSON.stringify({ name: 'wrapper', version: '1.0.0', main: 'index.js' }));
    fs.writeFileSync(path.join(wrapper, 'index.js'), "const easydate = require('easydate');\nmodule.exports = (ms) => easydate.format(ms);\n");
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'shop', private: true, dependencies: { easydate: '^2.0.0', wrapper: '^1.0.0' } }));
    fs.writeFileSync(path.join(app, 'app.js'), "console.log(require('wrapper')(Date.UTC(2026, 11, 5)));\n");
  });

  after(() => removeDir(app));

  it('says why with --debug, and records it with --include-dependencies', () => {
    const skipped = cli(['record', '--debug', '-p', 'easydate', '--', 'node', 'app.js'], app);
    assert.equal(skipped.status, 0, skipped.stderr);
    assert.match(skipped.stdout, /05\/12\/2026/);
    assert.match(skipped.stderr, /\[shadow-upgrade\] not recording easydate where another package \(wrapper\) loads it; only your own code is recorded\. Add --include-dependencies/);
    assert.equal(skipped.stderr.match(/not recording easydate/g)?.length, 1, 'said once');
    assert.match(skipped.stderr, /no calls were recorded/);

    const included = cli(['record', '--include-dependencies', '-p', 'easydate', '--', 'node', 'app.js'], app);
    assert.equal(included.status, 0, included.stderr);
    assert.match(included.stderr, /easydate@2\.0\.0: 1 calls/);
  });

  it('refuses a recordings folder it cannot write before running the command', () => {
    fs.writeFileSync(path.join(app, 'blocked'), '');
    const result = cli(['record', '--dir', 'blocked/inside', '-p', 'easydate', '--', 'node', 'app.js'], app);
    assert.equal(result.status, 2, 'a runtime error, as documented');
    assert.match(result.stderr, /Cannot write recordings to blocked\/inside: .*Choose another folder with --dir\./);
    assert.equal(result.stdout, '', 'the command was not run');
  });
});

describe('recording through a script that replaces NODE_OPTIONS', () => {
  let app: string;

  before(() => {
    app = tempDir('node-options');
    fs.cpSync(fixture('easydate-2'), path.join(app, 'node_modules', 'easydate'), { recursive: true });
    fs.writeFileSync(
      path.join(app, 'package.json'),
      JSON.stringify({ name: 'shop', private: true, scripts: { test: 'NODE_OPTIONS=--no-warnings node app.js' }, dependencies: { easydate: '^2.0.0' } }),
    );
    fs.writeFileSync(path.join(app, 'app.js'), "console.log(require('easydate').format(0));\n");
  });

  after(() => removeDir(app));

  it('names the script when nothing was recorded', () => {
    const result = cli(['record', '-p', 'easydate', '--', 'npm', 'test'], app);
    assert.match(result.stderr, /the test script sets NODE_OPTIONS and replaces the recorder's preload\. Keep the existing value: NODE_OPTIONS="\$NODE_OPTIONS …"/);
    assert.match(result.stderr, /no calls were recorded/);
  });
});

describe('recording when only scripts the command does not run replace NODE_OPTIONS', () => {
  let app: string;

  before(() => {
    app = tempDir('node-options-other');
    fs.writeFileSync(
      path.join(app, 'package.json'),
      JSON.stringify({ name: 'shop', private: true, scripts: { test: 'node app.js', 'typecheck:ci': 'NODE_OPTIONS=--no-warnings tsc' }, dependencies: { easydate: '^2.0.0' } }),
    );
    // The app never loads easydate, so nothing is recorded, for a reason unrelated to NODE_OPTIONS.
    fs.writeFileSync(path.join(app, 'app.js'), "console.log('no dates today');\n");
  });

  after(() => removeDir(app));

  it('does not blame a script that did not run', () => {
    const result = cli(['record', '-p', 'easydate', '--', 'npm', 'test'], app);
    assert.match(result.stderr, /no calls were recorded/);
    assert.doesNotMatch(result.stderr, /typecheck:ci/);
  });
});

describe('recording a package that is loaded but never called', () => {
  let app: string;

  before(() => {
    app = tempDir('load-only');
    fs.cpSync(fixture('easydate-2'), path.join(app, 'node_modules', 'easydate'), { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'shop', private: true, dependencies: { easydate: '^2.0.0' } }));
    fs.writeFileSync(path.join(app, 'load-only.js'), "require('easydate');\n");
  });

  after(() => removeDir(app));

  it('says nothing was recorded, with the hints, instead of "0 calls"', () => {
    const result = cli(['record', '-p', 'easydate', '--', 'node', 'load-only.js'], app);
    assert.match(result.stderr, /no calls were recorded/);
    assert.doesNotMatch(result.stderr, /0 calls/);
  });
});

describe('recording through a test runner that imports packages by file path (Vitest)', () => {
  // Vitest's module runner imports dependencies as /app/node_modules/<package>/index.js,
  // from its own file in node_modules. This stands in for it, so no runner is installed.
  const supported = typeof (Module as unknown as { registerHooks?: unknown }).registerHooks === 'function';
  let app: string;
  let recorded: ReturnType<typeof cli>;

  before(() => {
    app = tempDir('runner-import');
    fs.cpSync(fixture('easydate-2'), path.join(app, 'node_modules', 'easydate'), { recursive: true });
    const runner = path.join(app, 'node_modules', 'vite-node', 'dist');
    fs.mkdirSync(runner, { recursive: true });
    // Node only imports absolute paths as file URLs on Windows; Vitest passes the path elsewhere.
    fs.writeFileSync(
      path.join(runner, 'client.mjs'),
      "import { pathToFileURL } from 'node:url';\nexport const load = (file) => import(process.platform === 'win32' ? pathToFileURL(file).href : file);\n",
    );
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'shop', type: 'module', private: true, dependencies: { easydate: '^2.0.0' } }));
    fs.writeFileSync(
      path.join(app, 'test.js'),
      [
        "import path from 'node:path';",
        "import { load } from './node_modules/vite-node/dist/client.mjs';",
        "const easydate = (await load(path.resolve('node_modules/easydate/index.js'))).default;",
        'console.log(easydate.format(Date.UTC(2026, 11, 5)));',
        '',
      ].join('\n'),
    );
    recorded = cli(['record', '-p', 'easydate', '--', 'node', 'test.js'], app);
  });

  after(() => removeDir(app));

  it('records the package, under its name, for the code the runner runs', (t) => {
    if (!supported) return t.skip('this Node has no synchronous module hooks');
    assert.equal(recorded.status, 0, recorded.stderr);
    assert.match(recorded.stdout, /05\/12\/2026/);
    assert.match(recorded.stderr, /easydate@2\.0\.0: 1 calls/);
    const dir = path.join(app, '.shadow', 'recordings', 'easydate@2.0.0');
    const record = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.jsonl')) as string), 'utf8').split('\n')[0] as string);
    assert.deepEqual(record.target, { kind: 'export', module: 'easydate', path: ['format'] }, 'replay can load it by name');
  });

  it('replays it', (t) => {
    if (!supported) return t.skip('this Node has no synchronous module hooks');
    const result = cli(['check', 'easydate', '--from-dir', fixture('easydate-2'), '--to-dir', fixture('easydate-3')], app);
    assert.match(result.stdout, /compared 1 · same 0 · changed 1/);
  });
});

describe('recording a project tested with Jest, without the setup file', () => {
  let app: string;

  before(() => {
    app = tempDir('jest-hint');
    // Jest itself is not needed: without the setup file nothing is recorded either way.
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'shop', private: true, scripts: { test: 'jest --ci' }, dependencies: { easydate: '^2.0.0' } }));
  });

  after(() => removeDir(app));

  it('says to add the setup file', () => {
    const result = cli(['record', '-p', 'easydate', '--', 'npm', 'test'], app);
    assert.match(result.stderr, /this runs Jest: add "setupFilesAfterEnv": \["shadow-upgrade\/jest"\] to the Jest config/);
    assert.match(result.stderr, /no calls were recorded/);
  });
});
