import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { analyze, AnalyzeError, classify, sandboxRequirement, describeDiff, makeCallRenderer, makeLabeler, type CallVerdict, type Report } from '../src/analyze';
import type { DiffEntry } from '../src/diff/diff';
import { recordKey, sandboxSupported } from '../src/replay/runner';
import { RecordingStore } from '../src/recorder/store';
import { Recorder } from '../src/recorder/wrap';
import type { CallRecord, Encoded, Outcome } from '../src/types';
import { fixture, REPLAY_OPTIONS, removeDir, tempDir } from './helpers';

const DEC_5 = Date.UTC(2026, 11, 5);

/** Simulates an app using easydate 2.0.0 and stores what it did. */
async function recordApp(dir: string): Promise<void> {
  const session = 'app-session';
  const store = new RecordingStore(dir, session);
  store.writeMeta({ v: 1, session, pkg: 'easydate', version: '2.0.0', node: process.version, platform: process.platform, timeZone: 'UTC', locale: 'en-US', startedAt: 0 });
  const recorder = new Recorder({ pkg: 'easydate', version: '2.0.0', session, sink: (record) => store.add(record) });
  const easydate = recorder.wrapModule(require(fixture('easydate-2')), 'easydate');

  for (let day = 0; day < 3; day++) easydate.format(DEC_5 + day * 86_400_000); // invoice dates
  easydate(DEC_5).add(1).format(); // tracking page
  easydate.format(DEC_5, 'DD/MM/YYYY'); // checkout passes the format explicitly
  easydate.parse('not a date');
  easydate.info(DEC_5);
  easydate.toUnix(DEC_5);
  easydate.daysBetween(DEC_5, DEC_5 + 3 * 86_400_000);
  await easydate.nextBusinessDay(Date.UTC(2026, 11, 4));
  easydate.randomId();
  try {
    easydate.format(Promise.resolve(DEC_5) as unknown as number);
  } catch {
    // a promise the library never waits for: recorded but not replayable
  }
  store.flush();
}

describe('analyze', () => {
  let dir: string;
  let cache: string;
  let report: Report & { verdicts: CallVerdict[] };

  before(async () => {
    dir = tempDir('analyze');
    cache = tempDir('analyze-cache');
    await recordApp(dir);
    report = await analyze({
      ...REPLAY_OPTIONS,
      pkg: 'easydate',
      dir,
      from: { kind: 'dir', path: fixture('easydate-2') },
      to: { kind: 'dir', path: fixture('easydate-3') },
      install: { cacheDir: cache },
    });
  });

  after(() => {
    removeDir(dir);
    removeDir(cache);
  });

  const statusOf = (label: string, argsIncludes?: string) =>
    report.verdicts.filter((v) => v.label === label && (!argsIncludes || JSON.stringify(v.record.args).includes(argsIncludes))).map((v) => v.status);

  it('reports the versions and an overall verdict', () => {
    assert.equal(report.pkg, 'easydate');
    assert.equal(report.recordedVersion, '2.0.0');
    assert.equal(report.from.version, '2.0.0');
    assert.equal(report.to.version, '3.0.0');
    assert.equal(report.verdict, 'breaking');
    assert.deepEqual(report.warnings, []);
  });

  it('refuses to replay without the sandbox unless asked to', async () => {
    assert.equal(sandboxRequirement('22.13.0'), undefined);
    assert.equal(sandboxRequirement('23.5.0'), undefined);
    assert.match(sandboxRequirement('20.18.0') ?? '', /^Node 20\.18\.0 cannot confine replayed code: the sandbox needs Node 22\.13\+ or 23\.5\+\. .*pass --no-sandbox/);
    assert.match(sandboxRequirement('22.12.0') ?? '', /cannot confine/);
    if (!sandboxSupported()) {
      await assert.rejects(analyze({ pkg: 'easydate', dir, to: { kind: 'dir', path: fixture('easydate-3') } }), /cannot confine replayed code/);
    }
  });

  it('classifies every recorded call', () => {
    assert.deepEqual(statusOf('easydate.format()', '"DD/MM/YYYY"'), ['same']);
    assert.deepEqual(statusOf('easydate.daysBetween()'), ['same']);
    assert.deepEqual(statusOf('easydate.nextBusinessDay()'), ['same']);
    assert.deepEqual(statusOf('easydate.randomId()'), ['unstable']);
    assert.deepEqual(statusOf('easydate.parse()'), ['changed']);
    assert.deepEqual(statusOf('easydate.info()'), ['changed']);
    assert.deepEqual(statusOf('easydate.toUnix()'), ['changed']);
    assert.deepEqual(statusOf('easydate().add().format()'), ['changed']);
    assert.deepEqual(statusOf('easydate().add()'), ['same']);
    assert.ok(report.verdicts.some((v) => v.status === 'skipped' && /promise argument had not settled/.test(v.reason ?? '')));
  });

  it("adds what the new version's changelog says, and the lines about each change", () => {
    assert.equal(report.changelog?.file, 'CHANGELOG.md');
    assert.deepEqual(report.changelog?.entries.map((entry) => entry.version), ['3.0.0', '2.5.0'], 'after 2.0.0, up to 3.0.0');
    const format = report.groups.find((g) => g.label === 'easydate.format()');
    assert.deepEqual(format?.related, [{ version: '3.0.0', line: '`format()` now defaults to the US order, `MM/DD/YYYY`. Pass a pattern to keep the old order.' }]);
    const parse = report.groups.find((g) => g.label === 'easydate.parse()');
    assert.match(parse?.related?.[0]?.line ?? '', /^`parse\(\)` throws a `RangeError`/);
  });

  it('groups identical changes and keeps their callsites', () => {
    const format = report.groups.find((g) => g.label === 'easydate.format()');
    assert.ok(format);
    assert.equal(format.calls, 3);
    assert.equal(format.severity, 'changed');
    assert.equal(format.summary, 'The return value changed: "05/12/2026" → "12/05/2026".');
    assert.equal(format.callsites.length, 1);
    assert.match(format.callsites[0]?.site ?? '', /analyze\.test\.js:\d+$/);
    assert.equal(format.examples.length, 3);
    assert.deepEqual(format.examples[0] && { before: format.examples[0].before, after: format.examples[0].after }, { before: '"05/12/2026"', after: '"12/05/2026"' });
  });

  it('puts breaking groups first', () => {
    assert.deepEqual(
      report.groups.map((g) => [g.label, g.severity]),
      [
        ['easydate.info()', 'breaking'],
        ['easydate.parse()', 'breaking'],
        // Same severity: the group affecting the most calls comes first.
        ['easydate.format()', 'changed'],
        ['easydate.toUnix()', 'changed'],
        ['easydate().add().format()', 'changed'],
      ],
    );
    const chained = report.groups.find((g) => g.label === 'easydate().add().format()');
    assert.equal(chained?.examples[0]?.call, `easydate(${DEC_5}).add(1).format()`);
    const parse = report.groups.find((g) => g.label === 'easydate.parse()');
    assert.equal(parse?.summary, 'Used to return a value; now throws an error.');
    assert.equal(parse?.examples[0]?.after, 'throws RangeError: Invalid date: not a date');
  });

  it('counts totals', () => {
    const t = report.totals;
    assert.equal(t.recorded, report.verdicts.length);
    assert.equal(t.compared, t.same + t.changed + t.minor + t.noise);
    assert.equal(t.unstable, 1);
    assert.equal(t.skipped, 1);
    assert.equal(t.changed, 7);
  });

  it('says why calls were not compared, most common first', () => {
    assert.deepEqual(report.reasons, [
      { status: 'skipped', reason: 'a promise argument had not settled when the call finished', calls: 1 },
      { status: 'unstable', reason: 'gives a different result on every run (time, randomness or shared state)', calls: 1 },
    ]);
  });

  it('fails clearly when nothing was recorded', async () => {
    await assert.rejects(analyze({ pkg: 'missing', dir, to: { kind: 'npm', spec: '1.0.0' }, ...REPLAY_OPTIONS }), /No recordings found/);
  });

  it('lists the recorded versions when another one is asked for', async () => {
    await assert.rejects(
      analyze({ pkg: 'easydate', dir, recordedVersion: '1.0.0', to: { kind: 'dir', path: fixture('easydate-3') }, install: { cacheDir: cache }, ...REPLAY_OPTIONS }),
      (error: Error) => error instanceof AnalyzeError && error.message === 'No recordings of "easydate" 1.0.0. Recorded versions: 2.0.0. Pass one of them to --recorded.',
    );
  });

  it('fails clearly when every record uses a newer recording format', async () => {
    const future = tempDir('analyze-future');
    try {
      const store = new RecordingStore(future, 's');
      store.add({ ...report.verdicts[0]!.record, v: 2 } as unknown as CallRecord);
      store.flush();
      await assert.rejects(
        analyze({ pkg: 'easydate', dir: future, from: { kind: 'dir', path: fixture('easydate-2') }, to: { kind: 'dir', path: fixture('easydate-3') }, install: { cacheDir: cache }, ...REPLAY_OPTIONS }),
        (error: Error) => error instanceof AnalyzeError && /recording format v2/.test(error.message) && /Upgrade shadow-upgrade/.test(error.message),
      );
    } finally {
      removeDir(future);
    }
  });
});

describe('labels and descriptions', () => {
  const base: Omit<CallRecord, 'id' | 'target'> = {
    v: 1,
    session: 's',
    pkg: 'p',
    version: '1.0.0',
    construct: false,
    async: false,
    args: [],
    outcome: { kind: 'return', value: 1 },
    replayable: true,
    exact: true,
    time: 0,
  };

  it('reports a callback asked something new only when the old version answered everything', () => {
    const record: CallRecord = { ...base, id: 1, target: { kind: 'export', module: 'p', path: ['each'] } };
    const answered: Outcome = { kind: 'return', value: 1 };
    const asked: Outcome = { kind: 'skipped', reason: 'asked', asked: { callback: 0, args: ['12/24/2026'] } };
    const run = (old: Outcome, next: Outcome) => {
      const at = (outcome: Outcome) => new Map([[recordKey(record), outcome]]);
      return classify(record, { baselineA: at(old), baselineB: at(old), candidate: at(next) }, 'p.each()', { now: 0 });
    };
    const changed = run(answered, asked);
    assert.equal(changed.status, 'changed');
    assert.deepEqual(changed.diffs, [{ path: '$callback[0]', kind: 'callback', severity: 'changed', after: { $t: 'array', v: ['12/24/2026'] } }]);
    assert.equal(describeDiff(changed.diffs[0] as DiffEntry), 'The new version calls the callback with ("12/24/2026"), which the old version never did.');
    assert.equal(run(asked, asked).status, 'skipped', 'the old version could not be answered either: nothing is known');
  });

  it('names the argument that differs from what the callback was recorded with', () => {
    const record: CallRecord = { ...base, id: 3, target: { kind: 'export', module: 'p', path: ['parse'] } };
    const token = (raw: string) => ({ $t: 'object', v: { type: 'heading', raw, text: 'One' } }) as Encoded;
    const html = (text: string) => ({ $t: 'object', v: { type: 'html', raw: text, text } }) as Encoded;
    const asked: Outcome = { kind: 'skipped', reason: 'asked', asked: { callback: 0, args: [token('# One')], closest: [token('# One\n\n')] } };
    const at = (outcome: Outcome) => new Map([[recordKey(record), outcome]]);
    const answered: Outcome = { kind: 'return', value: 1 };
    const changed = classify(record, { baselineA: at(answered), baselineB: at(answered), candidate: at(asked) }, 'p.parse()', { now: 0 });
    assert.equal(changed.status, 'changed');
    assert.equal(
      describeDiff(changed.diffs[0] as DiffEntry),
      'The new version calls the callback with other arguments than the old version did. `args[0].raw` changed: "# One\\n\\n" → "# One".',
    );
    const both: Outcome = { kind: 'skipped', reason: 'asked', asked: { callback: 0, args: [html('<!-- x -->')], closest: [html('<!-- x -->\n\n')] } };
    const twice = classify(record, { baselineA: at(answered), baselineB: at(answered), candidate: at(both) }, 'p.parse()', { now: 0 });
    assert.equal(
      describeDiff(twice.diffs[0] as DiffEntry),
      'The new version calls the callback with other arguments than the old version did. `args[0].raw` changed: "<!-- x -->\\n\\n" → "<!-- x -->" (1 more difference in the arguments).',
    );
  });

  it('reports reordered dates from today as a change, not as time noise', () => {
    const now = Date.UTC(2026, 11, 1, 12);
    const [today, tomorrow] = [Date.UTC(2026, 11, 1), Date.UTC(2026, 11, 2)];
    const record: CallRecord = { ...base, id: 2, target: { kind: 'export', module: 'p', path: ['sortBy'] }, args: [{ $t: 'array', v: [tomorrow, today] }], outcome: { kind: 'return', value: { $t: 'array', v: [today, tomorrow] } } };
    const at = (v: number[]) => new Map([[recordKey(record), { kind: 'return', value: { $t: 'array', v } } as Outcome]]);
    const verdict = classify(record, { baselineA: at([today, tomorrow]), baselineB: at([today, tomorrow]), candidate: at([tomorrow, today]) }, 'p.sortBy()', { now });
    assert.equal(verdict.status, 'changed');
  });

  it('reports a date computed from an argument, but keeps the current time as noise', () => {
    const now = Date.UTC(2026, 11, 1, 12);
    const hour = 3_600_000;
    const run = (record: CallRecord, old: number, next: number) => {
      const at = (value: number) => new Map([[recordKey(record), { kind: 'return', value } as Outcome]]);
      return classify(record, { baselineA: at(old), baselineB: at(old), candidate: at(next) }, 'p.f()', { now }).status;
    };
    // tomorrow = add(today, 1): recorded earlier, reproduced by the old version, moved by the new one.
    const [today, tomorrow] = [Date.UTC(2026, 11, 1), Date.UTC(2026, 11, 2)];
    const add: CallRecord = { ...base, id: 3, target: { kind: 'export', module: 'p', path: ['add'] }, args: [today, 1], outcome: { kind: 'return', value: tomorrow } };
    assert.equal(run(add, tomorrow, tomorrow + hour), 'changed');
    // now(): recorded ten minutes ago, so the old version no longer gives the recorded value.
    const clock: CallRecord = { ...base, id: 4, target: { kind: 'export', module: 'p', path: ['now'] }, outcome: { kind: 'return', value: now - 10 * 60_000 } };
    assert.equal(run(clock, now, now + 60_000), 'noise');
  });

  it('labels chains, constructors and deep chains', () => {
    const records: CallRecord[] = [
      { ...base, id: 1, target: { kind: 'export', module: 'dayjs', path: [] } },
      { ...base, id: 2, target: { kind: 'result', parent: 1, path: ['add'] } },
      { ...base, id: 3, target: { kind: 'export', module: 'decimal.js', path: ['Decimal'] }, construct: true },
      { ...base, id: 4, target: { kind: 'result', parent: 99, path: ['format'] } },
    ];
    const label = makeLabeler(records);
    assert.equal(label(records[0] as CallRecord), 'dayjs()');
    assert.equal(label(records[1] as CallRecord), 'dayjs().add()');
    assert.equal(label(records[2] as CallRecord), 'new decimal.js.Decimal()');
    assert.equal(label(records[3] as CallRecord), '….format()');
  });

  it('labels property reads as values, not calls', () => {
    const root: CallRecord = { ...base, id: 6, target: { kind: 'export', module: 'easydate', path: [] } };
    const field: CallRecord = { ...base, id: 7, read: true, target: { kind: 'result', parent: 6, path: ['weekday'] } };
    assert.equal(makeLabeler([root, field])(field), 'easydate().weekday');
    const read: CallRecord = { ...base, id: 5, read: true, target: { kind: 'export', module: 'easydate', path: ['defaults', 'format'] } };
    assert.equal(makeLabeler([read])(read), 'easydate.defaults.format');
    assert.equal(makeCallRenderer([read])(read), 'easydate.defaults.format');
    assert.equal(describeDiff({ path: '$', kind: 'changed', severity: 'changed', before: 'DD/MM/YYYY', after: 'MM/DD/YYYY' }, 'The value'), 'The value changed: "DD/MM/YYYY" → "MM/DD/YYYY".');
  });

  it('describes each kind of difference', () => {
    assert.equal(describeDiff({ path: '$.weekend', kind: 'removed', severity: 'breaking', before: true }), '`$.weekend` is no longer present (was true).');
    assert.equal(describeDiff({ path: '$.quarter', kind: 'added', severity: 'info', after: 4 }), '`$.quarter` is new (4).');
    assert.equal(describeDiff({ path: '$', kind: 'type', severity: 'breaking', before: 1, after: '1' }), 'The return value changed type: number → string (1 → "1").');
  });
});
