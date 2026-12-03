import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { main } from '../src/cli/index';
import type { CliContext } from '../src/cli/context';
import { RecordingStore, versionDir } from '../src/recorder/store';
import { listRecorded } from '../src/recordings';
import type { CallRecord } from '../src/types';
import { removeDir, repoRoot, tempDir } from './helpers';

const call = (pkg: string, version: string, id: number, replayable = true): CallRecord => ({
  v: 1,
  id,
  session: 's',
  pkg,
  version,
  target: { kind: 'export', module: pkg, path: ['f'] },
  construct: false,
  async: false,
  args: [],
  outcome: { kind: 'return', value: id },
  replayable,
  exact: true,
  time: 0,
});

describe('stats and clean', () => {
  let cwd: string;
  let out: string;
  let err: string;
  let now: number | undefined;
  const ctx = (): CliContext => ({
    cwd,
    ...(now === undefined ? {} : { now }),
    env: {},
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
    color: false,
  });
  const run = async (...argv: string[]) => {
    out = '';
    err = '';
    const code = await main(argv, ctx());
    return { code, out, err };
  };

  beforeEach(() => {
    now = undefined;
    cwd = tempDir('stats');
    const store = new RecordingStore(`${cwd}/.shadow`, 's');
    store.add(call('dayjs', '1.11.0', 1));
    store.add(call('dayjs', '1.11.0', 2, false));
    store.add(call('dayjs', '1.10.0', 1));
    store.add(call('@acme/dates', '2.0.0', 1));
    store.flush();
    const recordedAt = new Date(Date.UTC(2026, 10, 20, 12));
    for (const [pkg, version] of [['dayjs', '1.11.0'], ['dayjs', '1.10.0'], ['@acme/dates', '2.0.0']] as const) {
      fs.utimesSync(`${versionDir(`${cwd}/.shadow`, pkg, version)}/s.jsonl`, recordedAt, recordedAt);
    }
  });

  afterEach(() => removeDir(cwd));

  it('lists every recorded version', async () => {
    const result = await run('stats');
    assert.equal(result.code, 0);
    assert.match(result.out, /^package\s+calls\s+replayable\s+sessions\s+last recorded\n/);
    assert.match(result.out, /@acme\/dates@2\.0\.0\s+1\s+100%\s+1\s+2026-11-20\n/);
    assert.match(result.out, /dayjs@1\.11\.0\s+2\s+50%\s+1\s+2026-11-20\n/);
  });

  it('lists one package, or one version of it', async () => {
    const all = await run('stats', 'dayjs');
    assert.match(all.out, /dayjs@1\.10\.0/);
    assert.match(all.out, /dayjs@1\.11\.0/);
    assert.doesNotMatch(all.out, /acme/);
    const one = await run('stats', 'dayjs@1.10.0');
    assert.doesNotMatch(one.out, /1\.11\.0/);
    assert.match((await run('stats', '@acme/dates')).out, /@acme\/dates@2\.0\.0/);
  });

  it('says when a package has no recordings', async () => {
    const result = await run('stats', 'lodash');
    assert.equal(result.code, 0);
    assert.equal(result.out, 'No recordings of lodash in .shadow.\n');
  });

  it('prints JSON for scripts, an empty list when nothing matches', async () => {
    const result = await run('stats', '--json');
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.out), [
      { pkg: '@acme/dates', version: '2.0.0', calls: 1, replayable: 1, sessions: 1, lastRecordedAt: '2026-11-20T12:00:00.000Z' },
      { pkg: 'dayjs', version: '1.10.0', calls: 1, replayable: 1, sessions: 1, lastRecordedAt: '2026-11-20T12:00:00.000Z' },
      { pkg: 'dayjs', version: '1.11.0', calls: 2, replayable: 1, sessions: 1, lastRecordedAt: '2026-11-20T12:00:00.000Z' },
    ]);
    assert.deepEqual(JSON.parse((await run('stats', 'lodash', '--json')).out), []);
  });

  it('says when records in a newer format are not counted', async () => {
    const file = `${versionDir(`${cwd}/.shadow`, 'dayjs', '1.11.0')}/s.jsonl`;
    fs.appendFileSync(file, `${JSON.stringify({ ...call('dayjs', '1.11.0', 3), v: 2 })}\n`);
    const text = await run('stats', 'dayjs@1.11.0');
    assert.match(text.out, /dayjs@1\.11\.0\s+2\s+50%\s+1\s+\S+\n\n1 record\(s\) use a newer recording format and are not counted\. Upgrade shadow-upgrade/);
    const json = JSON.parse((await run('stats', '--json')).out) as Array<{ version: string; newer?: number }>;
    assert.deepEqual(json.map((row) => row.newer), [undefined, undefined, 1]);
  });

  it('prints only the stats fields docs/json-report.md lists', async () => {
    const doc = fs.readFileSync(path.join(repoRoot, 'docs', 'json-report.md'), 'utf8');
    const section = doc.slice(doc.indexOf('## `stats --json`')).split('\n## ')[0] ?? '';
    const documented = new Set([...section.matchAll(/^\| `([a-zA-Z]+)`/gm)].map((match) => match[1]));
    fs.appendFileSync(`${versionDir(`${cwd}/.shadow`, 'dayjs', '1.11.0')}/s.jsonl`, `${JSON.stringify({ ...call('dayjs', '1.11.0', 9), v: 2 })}\n`);
    for (const row of JSON.parse((await run('stats', '--json')).out) as object[]) {
      for (const key of Object.keys(row)) assert.ok(documented.has(key), `stats --json writes "${key}", which docs/json-report.md does not list`);
    }
  });

  it('refuses more than one package', async () => {
    const result = await run('stats', 'dayjs', 'lodash');
    assert.equal(result.code, 2);
    assert.match(result.err, /at most one package/);
  });

  it('cleans one version of a package', async () => {
    const result = await run('clean', 'dayjs@1.10.0');
    assert.equal(result.code, 0);
    assert.equal(result.out, 'Deleted dayjs@1.10.0 (1 call)\n');
    assert.equal(fs.existsSync(versionDir(`${cwd}/.shadow`, 'dayjs', '1.10.0')), false);
    assert.deepEqual(
      listRecorded(`${cwd}/.shadow`).map((entry) => `${entry.pkg}@${entry.version}`),
      ['@acme/dates@2.0.0', 'dayjs@1.11.0'],
    );
  });

  it('cleans every version of a scoped or unscoped package', async () => {
    assert.match((await run('clean', 'dayjs')).out, /Deleted dayjs@1\.10\.0 \(1 call\)\nDeleted dayjs@1\.11\.0 \(2 calls\)/);
    assert.match((await run('clean', '@acme/dates')).out, /Deleted @acme\/dates@2\.0\.0/);
    assert.deepEqual(listRecorded(`${cwd}/.shadow`), []);
  });

  it('cleans nothing when no recording matches', async () => {
    const result = await run('clean', 'dayjs@9.9.9');
    assert.equal(result.code, 0);
    assert.equal(result.out, 'No recordings of dayjs@9.9.9 to clean.\n');
    assert.equal(listRecorded(`${cwd}/.shadow`).length, 3);
  });

  it('keeps the newest version of each package with --keep-latest', async () => {
    const result = await run('clean', '--keep-latest');
    assert.equal(result.code, 0);
    assert.equal(result.out, 'Deleted dayjs@1.10.0 (1 call)\n');
    assert.deepEqual(
      listRecorded(`${cwd}/.shadow`).map((entry) => `${entry.pkg}@${entry.version}`),
      ['@acme/dates@2.0.0', 'dayjs@1.11.0'],
    );
    assert.equal((await run('clean', '--keep-latest')).out, 'Nothing to clean.\n');
  });

  it('keeps the newest version of one package', async () => {
    const result = await run('clean', 'dayjs', '--keep-latest');
    assert.equal(result.out, 'Deleted dayjs@1.10.0 (1 call)\n');
    assert.equal((await run('clean', '@acme/dates', '--keep-latest')).out, 'No recordings of @acme/dates to clean.\n');
  });

  it('lists what would be deleted with --dry-run, and deletes nothing', async () => {
    assert.equal((await run('clean', 'dayjs', '--dry-run')).out, 'Would delete dayjs@1.10.0 (1 call)\nWould delete dayjs@1.11.0 (2 calls)\n');
    assert.equal((await run('clean', '--keep-latest', '--dry-run')).out, 'Would delete dayjs@1.10.0 (1 call)\n');
    assert.match((await run('clean', '--dry-run')).out, /^Would delete .*recordings\n$/);
    assert.equal(listRecorded(`${cwd}/.shadow`).length, 3);
  });

  it('deletes only sessions older than --older-than days', async () => {
    const DAY = 86_400_000;
    now = Date.UTC(2026, 11, 3);
    const recent = new RecordingStore(`${cwd}/.shadow`, 'recent');
    recent.writeMeta({ v: 1, session: 'recent', pkg: 'dayjs', version: '1.11.0', node: 'v24', platform: 'linux', timeZone: 'UTC', locale: 'en', startedAt: now - 2 * DAY });
    recent.add({ ...call('dayjs', '1.11.0', 1), session: 'recent' });
    recent.flush();
    // The sessions made in beforeEach have no metadata: their file time decides.
    const old = new Date(now - 40 * DAY);
    for (const [pkg, version] of [['dayjs', '1.11.0'], ['dayjs', '1.10.0'], ['@acme/dates', '2.0.0']] as const) fs.utimesSync(`${versionDir(`${cwd}/.shadow`, pkg, version)}/s.jsonl`, old, old);

    assert.equal((await run('clean', '--older-than', '30', 'dayjs', '--dry-run')).out, 'Would delete dayjs@1.10.0 session s (1 call, 2026-10-24)\nWould delete dayjs@1.11.0 session s (2 calls, 2026-10-24)\n');
    const result = await run('clean', '--older-than', '30');
    assert.equal(result.code, 0);
    assert.equal(result.out.split('\n').filter(Boolean).length, 3);
    assert.deepEqual(
      listRecorded(`${cwd}/.shadow`).map((entry) => `${entry.pkg}@${entry.version}:${entry.calls}`),
      ['dayjs@1.11.0:1'],
      'the recent session stays, and emptied version folders are gone',
    );
    assert.equal((await run('clean', '--older-than', '1')).out, 'Deleted dayjs@1.11.0 session recent (1 call, 2026-12-01)\n');
    assert.equal((await run('clean', '--older-than', '1')).out, 'No sessions older than 1 day to clean.\n');
  });

  it('refuses a bad --older-than, or one combined with --keep-latest', async () => {
    assert.match((await run('clean', '--older-than', 'soon')).err, /--older-than must be a number of days \(got "soon"\)/);
    assert.match((await run('clean', '--older-than', '3', '--keep-latest')).err, /not both/);
  });

  it('cleans everything without a package', async () => {
    const result = await run('clean');
    assert.equal(result.code, 0);
    assert.match(result.out, /^Deleted /);
    assert.deepEqual(listRecorded(`${cwd}/.shadow`), []);
  });
});
