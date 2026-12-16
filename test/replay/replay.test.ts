import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { quoteShellArg, installPackage } from '../../src/replay/install';
import { pathVariants, recordKey, replay, sandboxFlags, sandboxSupported, workerEnv } from '../../src/replay/runner';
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

  it('answers callbacks with what the app answered when recorded', async () => {
    const calls: CallRecord[] = [];
    const recorder = new Recorder({ pkg: 'easydate', version: '2.0.0', session: 'cb', sink: (r) => calls.push(r) });
    const easydate = recorder.wrapModule(loadFixture('easydate-2'), 'easydate');
    const orders = [
      { id: 'b', at: Date.UTC(2026, 11, 2) },
      { id: 'a', at: Date.UTC(2026, 11, 1) },
      { id: 'c', at: Date.UTC(2026, 11, 3) },
    ];
    const ids = (value: unknown) => ((value as { v: { $t: 'object'; v: { id: string } }[] }).v ?? []).map((order) => order.v.id);
    // The callback is the app's own code; replay must not need it.
    assert.deepEqual(easydate.sortBy(orders, (order: { at: number }) => order.at).map((o: { id: string }) => o.id), ['a', 'b', 'c']);
    const sort = calls[0] as CallRecord;
    assert.equal(sort.replayable, true);

    const [onV2, onV3] = await Promise.all([replay({ installDir: v2Dir, records: [sort] }), replay({ installDir: v3Dir, records: [sort] })]);
    const v2 = onV2.outcomes.get(recordKey(sort));
    const v3 = onV3.outcomes.get(recordKey(sort));
    assert.equal(v2?.kind, 'return');
    assert.equal(v3?.kind, 'return');
    assert.deepEqual(ids(v2?.kind === 'return' ? v2.value : null), ['a', 'b', 'c'], 'same version, same answers, same order');
    assert.deepEqual(ids(v3?.kind === 'return' ? v3.value : null), ['c', 'b', 'a'], 'the new version sorts newest first');
  });

  it('answers callbacks nested inside an options object', async () => {
    const calls: CallRecord[] = [];
    const recorder = new Recorder({ pkg: 'easydate', version: '2.0.0', session: 'nested', sink: (r) => calls.push(r) });
    const easydate = recorder.wrapModule(loadFixture('easydate-2'), 'easydate');
    const days = [Date.UTC(2026, 11, 2), Date.UTC(2026, 11, 1), Date.UTC(2026, 11, 3)];
    assert.deepEqual(easydate.sortBy(days, { by: (ms: number) => ms }), [days[1], days[0], days[2]]);
    const sort = calls[0] as CallRecord;
    assert.equal(sort.replayable, true);

    const [onV2, onV3] = await Promise.all([replay({ installDir: v2Dir, records: [sort] }), replay({ installDir: v3Dir, records: [sort] })]);
    assert.deepEqual(onV2.outcomes.get(recordKey(sort)), { kind: 'return', value: { $t: 'array', v: [days[1], days[0], days[2]] } });
    assert.deepEqual(onV3.outcomes.get(recordKey(sort)), { kind: 'return', value: { $t: 'array', v: [days[2], days[0], days[1]] } });
  });

  it('replays values read from library objects', async () => {
    const calls: CallRecord[] = [];
    const recorder = new Recorder({ pkg: 'easydate', version: '2.0.0', session: 'reads', sink: (r) => calls.push(r) });
    const easydate = recorder.wrapModule(loadFixture('easydate-2'), 'easydate');
    const sunday = easydate(Date.UTC(2026, 11, 6));
    assert.equal(sunday.weekday, 0);
    assert.equal(sunday.tomorrow.weekday, 1);
    const weekday = calls.find((r) => r.read && r.target.kind === 'result' && r.target.parent === calls[0]?.id && r.target.path[0] === 'weekday') as CallRecord;
    const mondayWeekday = calls[calls.length - 1] as CallRecord;

    const [onV2, onV3] = await Promise.all([replay({ installDir: v2Dir, records: calls }), replay({ installDir: v3Dir, records: calls })]);
    assert.deepEqual(onV2.outcomes.get(recordKey(weekday)), { kind: 'return', value: 0 });
    assert.deepEqual(onV3.outcomes.get(recordKey(weekday)), { kind: 'return', value: 7 }, 'v3 uses ISO weekdays');
    assert.deepEqual(onV3.outcomes.get(recordKey(mondayWeekday)), { kind: 'return', value: 1 }, 'read through an object that was itself read');
  });

  it('passes promise arguments that settle as recorded', async () => {
    const calls: CallRecord[] = [];
    const recorder = new Recorder({ pkg: 'easydate', version: '2.0.0', session: 'promise-arg', sink: (r) => calls.push(r) });
    const easydate = recorder.wrapModule(loadFixture('easydate-2'), 'easydate');
    const loaded = new Promise<number>((resolve) => setTimeout(() => resolve(Date.UTC(2026, 11, 5)), 1));
    assert.equal(await easydate.formatLater(loaded), '05/12/2026');
    await easydate.formatLater(Promise.reject(new Error('offline'))).catch(() => undefined);
    const [ok, failed] = calls as [CallRecord, CallRecord];
    assert.equal(ok.replayable, true);
    assert.equal(failed.replayable, true);

    const [onV2, onV3] = await Promise.all([replay({ installDir: v2Dir, records: calls }), replay({ installDir: v3Dir, records: calls })]);
    assert.deepEqual(onV2.outcomes.get(recordKey(ok)), { kind: 'return', value: '05/12/2026' });
    assert.deepEqual(onV3.outcomes.get(recordKey(ok)), { kind: 'return', value: '12/05/2026' }, 'the new default format shows through');
    const rejected = onV2.outcomes.get(recordKey(failed));
    assert.equal(rejected?.kind === 'throw' && (rejected.error as { $t: string; message?: string }).message, 'offline');
  });

  it('answers callbacks registered by an earlier call, and sees what the new version asks them', async () => {
    const calls: CallRecord[] = [];
    const recorder = new Recorder({ pkg: 'easydate', version: '2.0.0', session: 'registered', sink: (r) => calls.push(r) });
    const easydate = recorder.wrapModule(loadFixture('easydate-2'), 'easydate');
    // Like marked.use({ renderer }) and then marked.parse(): registered once, called later.
    easydate.addFormatter('invoice', (day: string) => `Invoice date: ${day}`);
    assert.equal(easydate.formatWith('invoice', Date.UTC(2026, 11, 5)), 'Invoice date: 05/12/2026');
    const formatWith = calls.find((r) => r.target.kind === 'export' && r.target.path[0] === 'formatWith') as CallRecord;
    assert.equal(formatWith.laterCallbacks?.length, 1);

    const [onV2, onV3] = await Promise.all([replay({ installDir: v2Dir, records: calls }), replay({ installDir: v3Dir, records: calls })]);
    assert.deepEqual(onV2.outcomes.get(recordKey(formatWith)), { kind: 'return', value: 'Invoice date: 05/12/2026' }, 'the same version gets the same answer');
    const v3 = onV3.outcomes.get(recordKey(formatWith));
    assert.equal(v3?.kind, 'skipped');
    assert.deepEqual(v3?.kind === 'skipped' && v3.asked, { callback: 0, args: ['12/05/2026'], closest: ['05/12/2026'] }, 'v3 asks the registered formatter about the new format, next to what v2 asked');
  });

  it('answers async callbacks with promises that settle as recorded', async () => {
    const calls: CallRecord[] = [];
    const recorder = new Recorder({ pkg: 'easydate', version: '2.0.0', session: 'async-cb', sink: (r) => calls.push(r) });
    const easydate = recorder.wrapModule(loadFixture('easydate-2'), 'easydate');
    const isFirstOrThird = async (day: string) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return day.startsWith('01') || day.startsWith('03');
    };
    assert.deepEqual(await easydate.filterDays(Date.UTC(2026, 11, 1), 3, isFirstOrThird), ['01/12/2026', '03/12/2026']);
    const filter = calls[0] as CallRecord;
    assert.equal(filter.replayable, true);
    assert.ok(filter.callbacks?.[0]?.calls.every((call) => call.async));

    const [onV2, onV3] = await Promise.all([replay({ installDir: v2Dir, records: [filter] }), replay({ installDir: v3Dir, records: [filter] })]);
    assert.deepEqual(onV2.outcomes.get(recordKey(filter)), { kind: 'return', value: { $t: 'array', v: ['01/12/2026', '03/12/2026'] } });
    const asked = onV3.outcomes.get(recordKey(filter));
    assert.equal(asked?.kind, 'skipped');
    assert.deepEqual(asked?.kind === 'skipped' && asked.asked, { callback: 0, args: ['12/01/2026'], closest: ['01/12/2026'] }, 'v3 asks about days in the new format');
  });

  it('skips a call when the library asks a callback something new, and rethrows recorded errors', async () => {
    const calls: CallRecord[] = [];
    const recorder = new Recorder({ pkg: 'easydate', version: '2.0.0', session: 'cb2', sink: (r) => calls.push(r) });
    const easydate = recorder.wrapModule(loadFixture('easydate-2'), 'easydate');
    easydate.sortBy([{ at: 2 }, { at: 1 }], (order: { at: number }) => order.at);
    assert.throws(() =>
      easydate.sortBy([{ at: 2 }, { at: 1 }], () => {
        throw new RangeError('no dates today');
      }),
    );
    const [answered, thrown] = calls as [CallRecord, CallRecord];
    // Forget one recorded answer, as if the new version asked about an item the old one never did.
    const forgetful: CallRecord = { ...answered, id: 99, callbacks: [{ calls: (answered.callbacks?.[0]?.calls ?? []).slice(1) }] };

    const run = await replay({ installDir: v2Dir, records: [forgetful, thrown] });
    // Same version, same questions in the same order: the first one it cannot answer is the one removed.
    const removed = answered.callbacks?.[0]?.calls[0]?.args;
    assert.deepEqual(run.outcomes.get(recordKey(forgetful)), {
      kind: 'skipped',
      reason: 'the version under test asked a callback something that was not recorded',
      // The closest recorded question: about the other item.
      asked: { callback: 0, args: removed, closest: [{ $t: 'object', v: { at: 2 } }] },
    });
    const rethrown = run.outcomes.get(recordKey(thrown));
    assert.equal(rethrown?.kind, 'throw');
    assert.match(JSON.stringify(rethrown), /no dates today/);
  });

  it('skips calls the sandbox blocks, and runs them when the sandbox is off', async (t) => {
    if (!sandboxSupported()) return t.skip('this Node has no stable permission model');
    const calls: CallRecord[] = [];
    const recorder = new Recorder({ pkg: 'sneaky', version: '1.0.0', session: 'sb', sink: (r) => calls.push(r) });
    const sneaky = recorder.wrapModule(loadFixture('sneaky'), 'sneaky');
    sneaky.compute(21);
    const note = path.join(cache, 'note.txt'); // removed with the cache folder
    sneaky.writeNote(note, 'hello');
    fs.rmSync(note);
    sneaky.nodeVersion();
    const [compute, write, spawnNode] = calls as [CallRecord, CallRecord, CallRecord];
    const dir = (await installPackage('sneaky', { kind: 'dir', path: fixture('sneaky') }, { cacheDir: cache })).dir;

    const sandboxed = await replay({ installDir: dir, records: calls });
    assert.deepEqual(sandboxed.outcomes.get(recordKey(compute)), { kind: 'return', value: 42 });
    assert.deepEqual(sandboxed.outcomes.get(recordKey(write)), { kind: 'skipped', reason: 'blocked by the replay sandbox (FileSystemWrite)' });
    const spawned = sandboxed.outcomes.get(recordKey(spawnNode));
    assert.equal(spawned?.kind, 'skipped');
    assert.match(spawned?.kind === 'skipped' ? spawned.reason : '', /^blocked by the replay sandbox/);

    assert.equal(fs.existsSync(note), false, 'the sandboxed replay wrote nothing');

    const open = await replay({ installDir: dir, records: [write], sandbox: false });
    assert.deepEqual(open.outcomes.get(recordKey(write)), { kind: 'return', value: 'written' });
    assert.equal(fs.existsSync(note), true);
  });

  it('replays default and named exports of an ES module, or skips them where Node cannot load it', async () => {
    const template = records[0] as CallRecord;
    const call = (id: number, keyPath: string[], args: CallRecord['args'], read = false): CallRecord => ({
      ...template,
      session: 'esm',
      id,
      pkg: 'tinyslug',
      version: '1.0.0',
      target: { kind: 'export', module: 'tinyslug', path: keyPath },
      args,
      ...(read ? { read: true as const } : {}),
      callbacks: undefined,
    });
    const slug = call(1, [], ['Hello World']);
    const words = call(2, ['words'], ['Hello World']);
    const separator = call(3, ['SEPARATOR'], [], true);
    const v1 = (await installPackage('tinyslug', { kind: 'dir', path: fixture('tinyslug-1') }, { cacheDir: cache })).dir;
    const v2 = (await installPackage('tinyslug', { kind: 'dir', path: fixture('tinyslug-2') }, { cacheDir: cache })).dir;
    const [one, two] = await Promise.all([replay({ installDir: v1, records: [slug, words, separator] }), replay({ installDir: v2, records: [slug, words, separator] })]);

    const canLoadEsm = (process.features as { require_module?: boolean }).require_module === true;
    if (!canLoadEsm) {
      for (const record of [slug, words, separator]) {
        assert.deepEqual(one.outcomes.get(recordKey(record)), { kind: 'skipped', reason: 'the package is an ES module, which needs Node 22.12 or newer to replay' });
      }
      return;
    }
    assert.deepEqual(one.outcomes.get(recordKey(slug)), { kind: 'return', value: 'hello-world' }, 'an empty path calls the default export');
    assert.deepEqual(two.outcomes.get(recordKey(slug)), { kind: 'return', value: 'hello_world' });
    assert.deepEqual(two.outcomes.get(recordKey(words)), { kind: 'return', value: { $t: 'array', v: ['hello', 'world'] } });
    assert.deepEqual(one.outcomes.get(recordKey(separator)), { kind: 'return', value: '-' });
    assert.deepEqual(two.outcomes.get(recordKey(separator)), { kind: 'return', value: '_' });
  });

  it('confines the worker only where Node has the stable permission model', () => {
    const paths = { reads: ['/tool', '/sandbox', '/tmp/job.json'], writes: ['/tmp/out.jsonl'] };
    const flags = ['--permission', '--allow-fs-read=/tool', '--allow-fs-read=/sandbox', '--allow-fs-read=/tmp/job.json', '--allow-fs-write=/tmp/out.jsonl'];
    for (const old of ['18.20.0', '20.19.0', '22.12.0', '23.4.0']) assert.equal(sandboxFlags(paths, old), undefined, old);
    for (const current of ['22.13.0', '23.5.0', '24.18.0']) assert.deepEqual(sandboxFlags(paths, current), flags, current);
  });

  it('also allows the real path behind a symlinked folder', () => {
    const real = tempDir('real');
    const link = `${real}-link`;
    fs.symlinkSync(real, link, 'junction');
    try {
      const variants = pathVariants(path.join(link, 'out.jsonl'));
      assert.equal(variants[0], path.join(link, 'out.jsonl'));
      assert.equal(variants[1], path.join(fs.realpathSync.native(real), 'out.jsonl'), 'the file does not exist yet: its folder is resolved');
    } finally {
      fs.rmSync(link, { recursive: true, force: true });
      removeDir(real);
    }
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
