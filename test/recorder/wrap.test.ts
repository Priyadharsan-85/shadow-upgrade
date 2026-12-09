import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRedactor } from '../../src/redact';
import { Recorder } from '../../src/recorder/wrap';
import type { CallRecord } from '../../src/types';

class EasyDate {
  // A real private field: proxies must never be used as `this` for it.
  #ms: number;
  readonly zone = 'UTC';
  constructor(ms: number) {
    this.#ms = ms;
  }
  get tomorrow(): EasyDate {
    return this.add(1);
  }
  add(days: number): EasyDate {
    return new EasyDate(this.#ms + days * 86_400_000);
  }
  format(): string {
    const d = new Date(this.#ms);
    return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
  }
  isBefore(other: EasyDate): boolean {
    return this.#ms < other.#ms;
  }
}

function makeLibrary() {
  const listeners: unknown[] = [];
  let saved: (() => unknown) | undefined;
  const lib = Object.assign((ms: number) => new EasyDate(ms), {
    on(fn: () => unknown): void {
      listeners.push(fn);
    },
    off(fn: () => unknown): boolean {
      const at = listeners.indexOf(fn);
      if (at >= 0) listeners.splice(at, 1);
      return at >= 0;
    },
    describe(fn: (...args: never[]) => unknown): string {
      return `${fn.name}/${fn.length}`;
    },
    keep(fn: () => unknown): void {
      saved = fn;
    },
    runKept(): unknown {
      return saved?.();
    },
    EasyDate,
    format: (ms: number) => new EasyDate(ms).format(),
    parse(text: string): number {
      if (!/^\d+$/.test(text)) throw new TypeError(`Invalid date: ${text}`);
      return Number(text);
    },
    async later(value: number): Promise<number> {
      return value * 2;
    },
    async doubleLater(value: Promise<number>): Promise<number> {
      return (await value) * 2;
    },
    async filterAsync<T>(items: T[], keep: (item: T) => Promise<boolean>): Promise<T[]> {
      const kept: T[] = [];
      for (const item of items) if (await keep(item)) kept.push(item);
      return kept;
    },
    map<T, U>(items: T[], fn: (item: T) => U): U[] {
      return items.map(fn);
    },
    sortBy<T>(items: T[], options: { key: (item: T) => number; mark?: boolean }): T[] {
      if (options.mark) (options as { seen?: boolean }).seen = true;
      return [...items].sort((a, b) => options.key(a) - options.key(b));
    },
    runHooks(value: number, options: { hooks: { before: (n: number) => number; after?: { last: (n: number) => number } } }): number {
      const before = options.hooks.before(value);
      return options.hooks.after ? options.hooks.after.last(before) : before;
    },
    deep(options: { a: { b: { c: { fn: () => number } } } }): number {
      return options.a.b.c.fn();
    },
    pipe(value: number, steps: ((n: number) => number)[]): number {
      return steps.reduce((acc, step) => step(acc), value);
    },
    sameObject(a: object, b: object): boolean {
      return a === b;
    },
    settings: { user: 'priya', password: 'hunter2' },
    DEFAULT_FORMAT: 'DD/MM/YYYY',
    limits: Object.freeze({ maxDays: 3650 }),
    utils: {
      pad(n: number): string {
        return String(n).padStart(2, '0');
      },
    },
  });
  return lib;
}

function setup(options: { maxCalls?: number; sample?: number; random?: () => number } = {}) {
  const records: CallRecord[] = [];
  const recorder = new Recorder({
    pkg: 'easydate',
    version: '2.0.0',
    session: 'test',
    sink: (record) => records.push(record),
    redactor: createRedactor(),
    now: () => 1000,
    ...options,
  });
  const lib = recorder.wrapModule(makeLibrary(), 'easydate');
  return { lib, records, recorder };
}

describe('Recorder', () => {
  it('records export calls with arguments, results and the callsite', () => {
    const { lib, records } = setup();
    assert.equal(lib.format(0), '01/01/1970');
    assert.equal(records.length, 1);
    const [record] = records as [CallRecord];
    assert.deepEqual(record.target, { kind: 'export', module: 'easydate', path: ['format'] });
    assert.deepEqual(record.args, [0]);
    assert.deepEqual(record.outcome, { kind: 'return', value: '01/01/1970' });
    assert.equal(record.replayable, true);
    assert.equal(record.exact, true);
    assert.equal(record.time, 1000);
    assert.match(record.callsite ?? '', /wrap\.test\.js:\d+$/);
  });

  it('follows chains of calls on returned library objects', () => {
    const { lib, records } = setup();
    assert.equal(lib(0).add(1).format(), '02/01/1970');
    assert.equal(records.length, 3);
    const [root, add, format] = records as [CallRecord, CallRecord, CallRecord];
    assert.deepEqual(root.target, { kind: 'export', module: 'easydate', path: [] });
    assert.equal(root.outcome.kind, 'handle');
    assert.equal(root.outcome.kind === 'handle' && root.outcome.cls, 'EasyDate');
    assert.deepEqual(add.target, { kind: 'result', parent: root.id, path: ['add'] });
    assert.deepEqual(format.target, { kind: 'result', parent: add.id, path: ['format'] });
    assert.deepEqual(format.outcome, { kind: 'return', value: '02/01/1970' });
  });

  it('records library objects passed back as arguments as live references', () => {
    const { lib, records } = setup();
    const a = lib(0);
    const b = lib(1000);
    assert.equal(a.isBefore(b), true);
    const call = records.at(-1) as CallRecord;
    assert.deepEqual(call.args, [{ $t: 'live', id: (records[1] as CallRecord).id }]);
    assert.equal(call.replayable, true);
  });

  it('keeps classes, constructors and instanceof working', () => {
    const { lib, records } = setup();
    const date = new lib.EasyDate(0);
    assert.ok(date instanceof lib.EasyDate);
    assert.ok(lib(5) instanceof EasyDate);
    assert.equal(date.format(), '01/01/1970');
    assert.equal((records[0] as CallRecord).construct, true);
    assert.deepEqual((records[0] as CallRecord).target, { kind: 'export', module: 'easydate', path: ['EasyDate'] });
  });

  it('records thrown errors and rethrows them unchanged', () => {
    const { lib, records } = setup();
    assert.throws(() => lib.parse('soon'), { name: 'TypeError', message: 'Invalid date: soon' });
    assert.deepEqual((records[0] as CallRecord).outcome, {
      kind: 'throw',
      error: { $t: 'error', name: 'TypeError', message: 'Invalid date: soon' },
    });
  });

  it('records async calls once the promise settles', async () => {
    const { lib, records } = setup();
    const pending = lib.later(21);
    assert.equal(records.length, 0);
    assert.equal(await pending, 42);
    assert.equal(records.length, 1);
    assert.equal((records[0] as CallRecord).async, true);
    assert.deepEqual((records[0] as CallRecord).outcome, { kind: 'return', value: 42 });
  });

  it('logs what callbacks were asked and answered, and skips nested library calls', () => {
    const { lib, records } = setup();
    assert.deepEqual(
      lib.map([1, 2], (n) => lib.utils.pad(n)),
      ['01', '02'],
    );
    assert.equal(records.length, 1, 'calls made inside the library call are not recorded');
    const map = records[0] as CallRecord;
    assert.equal(map.replayable, true);
    assert.deepEqual(map.args, [{ $t: 'array', v: [1, 2] }, { $t: 'callback', id: 0 }]);
    const list = { $t: 'array', v: [1, 2] };
    assert.deepEqual(map.callbacks, [
      {
        calls: [
          { args: [1, 0, list], outcome: { kind: 'return', value: '01' } },
          { args: [2, 1, list], outcome: { kind: 'return', value: '02' } },
        ],
      },
    ]);
    assert.equal(lib.utils.pad(3), '03');
    assert.deepEqual((records[1] as CallRecord).target.kind === 'export' && (records[1] as CallRecord).target, {
      kind: 'export',
      module: 'easydate',
      path: ['utils', 'pad'],
    });
  });

  it('gives the library the same function every time, so identity checks still work', () => {
    const { lib } = setup();
    const handler = () => 'clicked';
    lib.on(handler);
    assert.equal(lib.off(handler), true, 'off() finds the handler on() stored');
    assert.equal(lib.describe(function named(_a: never, _b: never) {}), 'named/2', 'name and length are kept');
  });

  it('logs a callback registered earlier in the later call that uses it', () => {
    const { lib, records } = setup();
    lib.keep(() => 'answer'); // like marked.use({ renderer })
    assert.equal(lib.runKept(), 'answer'); // like marked.parse()
    const [keep, run] = records as [CallRecord, CallRecord];
    assert.deepEqual(keep.callbacks, [{ calls: [] }], 'not called while keep() ran');
    assert.deepEqual(run.laterCallbacks, [{ record: keep.id, callback: 0, calls: [{ args: [], outcome: { kind: 'return', value: 'answer' } }] }]);
    assert.equal(run.replayable, true);
  });
  it('logs callbacks that throw', () => {
    const { lib, records } = setup();
    assert.throws(() =>
      lib.map([1], () => {
        throw new RangeError('no');
      }),
    );
    const [invocation] = (records[0] as CallRecord).callbacks?.[0]?.calls ?? [];
    assert.equal(invocation?.outcome.kind, 'throw');
  });

  it('gives up on callbacks it cannot answer for at replay', () => {
    const { lib, records } = setup();
    lib.map(Array.from({ length: 1001 }, (_, i) => i), (n) => n);
    lib.map([1], async (n) => n); // the library never waits for the promise
    lib.map([1], () => () => 1);
    assert.equal((records[0] as CallRecord).replayable, false);
    assert.match((records[0] as CallRecord).reason ?? '', /more than 1000 times/);
    assert.equal((records[1] as CallRecord).replayable, false);
    assert.match((records[1] as CallRecord).reason ?? '', /promise had not settled/);
    assert.equal((records[2] as CallRecord).replayable, false);
    assert.match((records[2] as CallRecord).reason ?? '', /returned a function or promise/);
  });

  it('records values the app reads from library objects, and follows objects read', () => {
    const { lib, records } = setup();
    const date = lib(0);
    assert.equal(date.zone, 'UTC');
    assert.equal(date.tomorrow.format(), '02/01/1970');
    const [root, zone, tomorrow, format] = records as [CallRecord, CallRecord, CallRecord, CallRecord];
    assert.deepEqual([zone.read, zone.target, zone.outcome], [true, { kind: 'result', parent: root.id, path: ['zone'] }, { kind: 'return', value: 'UTC' }]);
    assert.deepEqual([tomorrow.read, tomorrow.target, tomorrow.outcome.kind], [true, { kind: 'result', parent: root.id, path: ['tomorrow'] }, 'handle']);
    assert.deepEqual(format.target, { kind: 'result', parent: tomorrow.id, path: ['format'] }, 'calls on an object that was read are recorded');
    assert.equal(records.length, 4, 'the library reading its own fields is not recorded');
  });

  it('records how promise arguments settled when the library waits for them', async () => {
    const { lib, records } = setup();
    assert.equal(await lib.doubleLater(Promise.resolve(21)), 42);
    await assert.rejects(lib.doubleLater(Promise.reject(new RangeError('no date'))), /no date/);
    const pending = new Promise<number>(() => undefined);
    lib.sameObject(pending, pending); // the library never waits for it
    const [resolved, rejected, ignored] = records as [CallRecord, CallRecord, CallRecord];
    assert.equal(resolved.replayable, true);
    assert.deepEqual(resolved.args, [{ $t: 'promise', settled: { kind: 'return', value: 21 } }]);
    assert.equal(rejected.replayable, true);
    const [arg] = rejected.args as [{ $t: 'promise'; settled?: { kind: string } }];
    assert.equal(arg.settled?.kind, 'throw');
    assert.equal(ignored.replayable, false);
    assert.match(ignored.reason ?? '', /had not settled/);
  });

  it('logs how async callbacks settled when the library waits for them', async () => {
    const { lib, records } = setup();
    const kept = await lib.filterAsync([1, 2, 3], async (n) => {
      if (n === 3) throw new RangeError('three');
      return n % 2 === 1;
    }).catch((error: Error) => error.message);
    assert.equal(kept, 'three', 'the library still sees the rejection');
    const record = records[0] as CallRecord;
    assert.equal(record.replayable, true);
    assert.deepEqual(
      record.callbacks?.[0]?.calls.map((call) => [call.args[0], call.async, call.outcome.kind, call.outcome.kind === 'return' ? call.outcome.value : null]),
      [
        [1, true, 'return', true],
        [2, true, 'return', false],
        [3, true, 'throw', null],
      ],
    );
  });

  it('logs callbacks inside options objects and arrays, without changing the app object', () => {
    const { lib, records } = setup();
    const options = Object.freeze({ key: (n: number) => -n, mark: false });
    assert.deepEqual(lib.sortBy([1, 3, 2], options), [3, 2, 1]);
    assert.equal(lib.pipe(2, [(n) => n + 1, (n) => n * 10]), 30);
    const [sort, pipe] = records as [CallRecord, CallRecord];
    assert.equal(sort.replayable, true);
    assert.deepEqual(sort.args[1], { $t: 'object', v: { key: { $t: 'callback', id: 0 }, mark: false } });
    assert.ok((sort.callbacks?.[0]?.calls.length ?? 0) > 0);
    assert.equal(pipe.replayable, true);
    assert.deepEqual(pipe.args[1], { $t: 'array', v: [{ $t: 'callback', id: 0 }, { $t: 'callback', id: 1 }] });
    assert.deepEqual(
      pipe.callbacks?.map((log) => log.calls),
      [[{ args: [2], outcome: { kind: 'return', value: 3 } }], [{ args: [3], outcome: { kind: 'return', value: 30 } }]],
    );
  });

  it('logs callbacks nested a few levels inside options, and stops deeper than that', () => {
    const { lib, records } = setup();
    const options = { hooks: { before: (n: number) => n + 1, after: Object.freeze({ last: (n: number) => n * 10 }) } };
    assert.equal(lib.runHooks(1, options), 20);
    assert.equal(lib.deep({ a: { b: { c: { fn: () => 7 } } } }), 7);
    const [hooks, deep] = records as [CallRecord, CallRecord];
    assert.equal(hooks.replayable, true);
    assert.deepEqual(hooks.args[1], {
      $t: 'object',
      v: { hooks: { $t: 'object', v: { before: { $t: 'callback', id: 0 }, after: { $t: 'object', v: { last: { $t: 'callback', id: 1 } } } } } },
    });
    assert.deepEqual(
      hooks.callbacks?.map((log) => log.calls),
      [[{ args: [1], outcome: { kind: 'return', value: 2 } }], [{ args: [2], outcome: { kind: 'return', value: 20 } }]],
    );
    assert.equal(Object.isFrozen(options.hooks.after), true, "the app's objects are untouched");
    assert.equal(deep.replayable, false, 'four levels down is too deep');
  });

  it('copies an options object only when it holds app functions and the call is recorded', () => {
    const { lib, records } = setup({ sample: 0.5, random: () => 0.9 });
    const plain = { a: 1 };
    assert.equal(lib.sameObject(plain, plain), true, 'not sampled: passed as it is');
    const mutated = { key: (n: number) => n, mark: true };
    lib.sortBy([1], mutated);
    assert.equal((mutated as { seen?: boolean }).seen, true, 'a call that is not recorded sees the app object');
    assert.equal(records.length, 0);

    const recorded = setup();
    const withFn = { key: (n: number) => n, mark: true };
    recorded.lib.sortBy([1], withFn);
    assert.equal((withFn as { seen?: boolean }).seen, undefined, 'a recorded call works on a copy');
    const tricky = {
      get key() {
        return (n: number) => n;
      },
    };
    recorded.lib.sortBy([1], tricky);
    const getter = recorded.records[1] as CallRecord;
    assert.equal(getter.callbacks, undefined, 'an object with getters is not copied');
    assert.equal(getter.exact, false, 'the getter is not run while encoding, so the input is not exact');
  });

  it('passes library functions back as themselves, not as callbacks', () => {
    const { lib, records } = setup();
    assert.deepEqual(lib.map([3], lib.utils.pad), ['03']);
    assert.equal((records[0] as CallRecord).callbacks, undefined);
    assert.equal((records[0] as CallRecord).replayable, false, 'a library function cannot be stored');
  });

  it('deduplicates identical calls from the same line', () => {
    const { lib, records } = setup();
    for (let i = 0; i < 5; i++) lib.format(0);
    assert.equal(records.length, 1);
  });

  it('stops recording at the configured limit but keeps working', () => {
    const { lib, records, recorder } = setup({ maxCalls: 2 });
    for (let i = 0; i < 5; i++) assert.equal(typeof lib.format(i * 86_400_000), 'string');
    assert.equal(records.length, 2);
    assert.equal(recorder.count, 2);
  });

  it('samples whole call chains, deciding only at the first call', () => {
    const rolls = [0.1, 0.9, 0.3, 0.7];
    let asked = 0;
    const { lib, records } = setup({ sample: 0.5, random: () => rolls[asked++] ?? 0 });

    assert.equal(lib.format(0), '01/01/1970'); // 0.1 < 0.5: recorded
    assert.equal(lib.format(86_400_000), '02/01/1970'); // 0.9: skipped, still works
    // 0.3: recorded, and so is the whole chain on its result, without rolling again
    assert.equal(lib(0).add(1).add(1).format(), '03/01/1970');
    // 0.7: skipped, and so is everything called on its result
    assert.equal(lib(0).add(2).format(), '03/01/1970');

    assert.equal(asked, 4, 'calls on results never roll the dice');
    assert.deepEqual(
      records.map((r) => (r.target.kind === 'export' ? `export:${r.target.path.join('.') || '()'}` : `result:${r.target.path.join('.')}`)),
      ['export:format', 'export:()', 'result:add', 'result:add', 'result:format'],
    );
    // Every recorded child points at a recorded parent, so the chain replays.
    const ids = new Set(records.map((r) => r.id));
    for (const r of records) if (r.target.kind === 'result') assert.ok(ids.has(r.target.parent));
  });

  it('records everything when sample is 1', () => {
    const { lib, records } = setup({ sample: 1, random: () => assert.fail('no rolls needed') });
    lib.format(0);
    lib(0).format();
    assert.equal(records.length, 3);
  });

  it('records values the app reads from the exports', () => {
    const { lib, records } = setup();
    for (let i = 0; i < 3; i++) assert.equal(lib.DEFAULT_FORMAT, 'DD/MM/YYYY'); // one line: stored once
    assert.equal(lib.settings.user, 'priya');
    assert.equal(lib.limits.maxDays, 3650);
    assert.deepEqual(
      records.map((r) => [r.read, r.target, r.args, r.outcome]),
      [
        [true, { kind: 'export', module: 'easydate', path: ['DEFAULT_FORMAT'] }, [], { kind: 'return', value: 'DD/MM/YYYY' }],
        [true, { kind: 'export', module: 'easydate', path: ['settings', 'user'] }, [], { kind: 'return', value: 'priya' }],
        [true, { kind: 'export', module: 'easydate', path: ['limits', 'maxDays'] }, [], { kind: 'return', value: 3650 }],
      ],
    );
    assert.ok(records.every((r) => r.replayable && r.exact && r.callsite));
  });

  it('redacts secrets that are read', () => {
    const { lib, records } = setup();
    assert.equal(lib.settings.password, 'hunter2', 'the app still gets the real value');
    assert.deepEqual((records[0] as CallRecord).outcome, { kind: 'return', value: { $t: 'redacted' } });
  });

  it('does not record functions, missing properties or interop probes', () => {
    const { lib, records } = setup();
    void lib.format;
    void lib.utils;
    void (lib as unknown as Record<string, unknown>).missing;
    void (lib as unknown as Record<string, unknown>).then;
    void (lib as unknown as Record<string, unknown>).__esModule;
    void lib.name;
    void lib.length;
    assert.deepEqual(records, []);
  });

  it('marks redacted arguments as inexact', () => {
    const { lib, records } = setup();
    lib.utils.pad({ token: 'abc' } as unknown as number);
    assert.equal((records[0] as CallRecord).exact, false);
    assert.deepEqual((records[0] as CallRecord).args, [{ $t: 'object', v: { token: { $t: 'redacted' } } }]);
  });

  it('returns stable identities for repeated property access', () => {
    const { lib } = setup();
    assert.equal(lib.format, lib.format);
    assert.equal(lib.utils, lib.utils);
    const date = lib(0);
    assert.equal(date.format, date.format);
    assert.equal(lib.settings.password, 'hunter2', 'non-function values are passed through');
  });
});
