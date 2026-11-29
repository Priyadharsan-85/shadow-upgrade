import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { quoteShellArg, installPackage } from '../../src/replay/install';
import { recordKey, replay, workerEnv } from '../../src/replay/runner';
import { Recorder } from '../../src/recorder/wrap';
import type { CallRecord } from '../../src/types';
import { fixture, removeDir, tempDir } from '../helpers';

const loadFixture = (name: string) => require(fixture(name));

async function recordSample(): Promise<CallRecord[]> {
  const records: CallRecord[] = [];
  const recorder = new Recorder({ pkg: 'easydate', version: '2.0.0', session: 's', sink: (r) => records.push(r) });
  const easydate = recorder.wrapModule(loadFixture('easydate-2'), 'easydate');
  easydate.format(Date.UTC(2026, 11, 5)); // 05/12/2026
  easydate(Date.UTC(2026, 11, 5)).add(1).format(); // chain
  const a = easydate(0);
  a.isBefore(easydate(1000)); // live argument
  try {
    easydate.parse('soon');
  } catch {
    // not reached in v2
  }
  await easydate.nextBusinessDay(Date.UTC(2026, 11, 4)); // async, Friday -> Monday
  easydate.daysBetween(0, 86400000 * 3);
  [1, 2].map((n) => easydate.toUnix(n * 1000)); // array callback is ours, not the library's
  return records;
}

describe('replay', () => {
  let cache: string;
  let records: CallRecord[];
  let v2Dir: string;
  let v3Dir: string;

  before(async () => {
    cache = tempDir('sandboxes');
    records = await recordSample();
    v2Dir = (await installPackage('easydate', { kind: 'dir', path: fixture('easydate-2') }, { cacheDir: cache })).dir;
    v3Dir = (await installPackage('easydate', { kind: 'dir', path: fixture('easydate-3') }, { cacheDir: cache })).dir;
  });

  after(() => removeDir(cache));

  it('installs local package folders into separate sandboxes', async () => {
    const installed = await installPackage('easydate', { kind: 'dir', path: fixture('easydate-3') }, { cacheDir: cache });
    assert.equal(installed.version, '3.0.0');
    assert.notEqual(v2Dir, v3Dir);
    await assert.rejects(installPackage('other-name', { kind: 'dir', path: fixture('easydate-2') }, { cacheDir: cache }), /expected "other-name"/);
  });

  it('reproduces the recorded outcomes on the same version', async () => {
    const run = await replay({ installDir: v2Dir, records });
    assert.equal(run.exitCode, 0);
    assert.equal(run.outcomes.size, records.length);
    for (const record of records) {
      const outcome = run.outcomes.get(recordKey(record));
      if (record.outcome.kind === 'handle') {
        assert.equal(outcome?.kind, 'handle');
      } else {
        assert.deepEqual(outcome, record.outcome, `call #${record.id}`);
      }
    }
  });

  it('shows the new behaviour on the new version', async () => {
    const run = await replay({ installDir: v3Dir, records });
    const byPath = (name: string) => records.find((r) => r.target.kind === 'export' && r.target.path.join('.') === name) as CallRecord;

    assert.deepEqual(run.outcomes.get(recordKey(byPath('format'))), { kind: 'return', value: '12/05/2026' });
    const parse = run.outcomes.get(recordKey(byPath('parse')));
    assert.equal(parse?.kind, 'throw');
    assert.deepEqual(run.outcomes.get(recordKey(byPath('daysBetween'))), { kind: 'return', value: 3 });
    assert.deepEqual(run.outcomes.get(recordKey(byPath('nextBusinessDay'))), { kind: 'return', value: '07/12/2026' });

    const chained = records.find((r) => r.target.kind === 'result' && r.target.path[0] === 'format') as CallRecord;
    assert.deepEqual(run.outcomes.get(recordKey(chained)), { kind: 'return', value: '12/06/2026' });
    const isBefore = records.find((r) => r.target.kind === 'result' && r.target.path[0] === 'isBefore') as CallRecord;
    assert.deepEqual(run.outcomes.get(recordKey(isBefore)), { kind: 'return', value: true });
  });

  it('reports missing functions as thrown TypeErrors', async () => {
    const missing: CallRecord = { ...(records[0] as CallRecord), id: 999, target: { kind: 'export', module: 'easydate', path: ['removedFn'] } };
    const run = await replay({ installDir: v2Dir, records: [missing] });
    const outcome = run.outcomes.get(recordKey(missing));
    assert.equal(outcome?.kind, 'throw');
    assert.match(JSON.stringify(outcome), /removedFn is not a function/);
  });

  it('skips calls that cannot be replayed', async () => {
    const opaque: CallRecord = { ...(records[0] as CallRecord), id: 1000, replayable: false, reason: 'arguments contain functions or promises' };
    const orphan: CallRecord = { ...(records[0] as CallRecord), id: 1001, target: { kind: 'result', parent: 12345, path: ['format'] } };
    const run = await replay({ installDir: v2Dir, records: [opaque, orphan] });
    assert.equal(run.outcomes.get(recordKey(opaque))?.kind, 'skipped');
    assert.equal(run.outcomes.get(recordKey(orphan))?.kind, 'skipped');
  });

  it('replays property reads, including ones that now fail', async () => {
    const reads: CallRecord[] = [];
    const recorder = new Recorder({ pkg: 'easydate', version: '2.0.0', session: 'r', sink: (r) => reads.push(r) });
    const easydate = recorder.wrapModule(loadFixture('easydate-2'), 'easydate');
    assert.equal(easydate.version, '2.0.0');
    assert.equal(reads.length, 1);
    const read = reads[0] as CallRecord;
    const broken: CallRecord = { ...read, id: 2, target: { kind: 'export', module: 'easydate', path: ['gone', 'value'] } };

    const [onV2, onV3] = await Promise.all([replay({ installDir: v2Dir, records: [read, broken] }), replay({ installDir: v3Dir, records: [read, broken] })]);
    assert.deepEqual(onV2.outcomes.get(recordKey(read)), { kind: 'return', value: '2.0.0' });
    assert.deepEqual(onV3.outcomes.get(recordKey(read)), { kind: 'return', value: '3.0.0' });
    const failed = onV3.outcomes.get(recordKey(broken));
    assert.equal(failed?.kind, 'throw', 'reading through a missing object throws, as it would in the app');
  });

  it('runs the worker with a minimal environment', () => {
    const env = workerEnv('Asia/Kolkata', { PATH: '/bin', NODE_OPTIONS: '--require x', AWS_SECRET_ACCESS_KEY: 'x', SHADOW_PACKAGES: 'x' });
    assert.deepEqual(env, { PATH: '/bin', TZ: 'Asia/Kolkata', NODE_ENV: 'production' });
  });

  it('quotes shell arguments for each platform', () => {
    assert.equal(quoteShellArg('dayjs@1.11.0'), 'dayjs@1.11.0');
    assert.equal(quoteShellArg('pkg@^2.0.0', 'win32'), '"pkg@^2.0.0"');
    assert.equal(quoteShellArg("it's", 'linux'), `'it'\\''s'`);
  });
});
