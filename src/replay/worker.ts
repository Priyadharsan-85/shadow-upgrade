/**
 * Replay worker. Runs in its own Node.js process with the package version
 * under test installed in a sandbox folder:
 *
 *   node worker.js <job.json>
 *
 * Results are appended to the job's output file as JSON lines, in batches,
 * so a crash or timeout still leaves the calls that finished.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { diffValues } from '../diff/diff';
import { handleClass, isHandle } from '../handles';
import { createRedactor } from '../redact';
import { CALLBACK_ARG_LIMITS, decode, encode, encodeRead, type EncodeOptions } from '../serialize';
import type { CallRecord, Encoded, Outcome } from '../types';

export interface ReplayJob {
  installDir: string;
  records: CallRecord[];
  outFile: string;
  callTimeoutMs: number;
  redaction: { enabled: boolean; extraKeys: string[] };
}

export interface ReplayLine {
  key: string;
  outcome: Outcome;
}

export const recordKey = (record: Pick<CallRecord, 'session' | 'id'>): string => `${record.session}#${record.id}`;

const SNAPSHOT_LIMITS: EncodeOptions = { maxDepth: 4, maxItems: 50, maxString: 2000 };

class MissingLiveObject extends Error {}

/** Thrown into the library when it asks a callback something that was never recorded. */
class UnansweredCallback extends Error {
  override name = 'UnansweredCallback';
}

/**
 * Errors that say nothing about the version, because they would happen on
 * every version: the permission model stopped the call (writing a file,
 * starting a process...), or this Node cannot load the ES module synchronously.
 */
function notComparable(error: unknown): Outcome | undefined {
  const failure = error as { code?: unknown; permission?: unknown } | null;
  switch (failure?.code) {
    case 'ERR_ACCESS_DENIED': {
      const what = typeof failure.permission === 'string' ? ` (${failure.permission})` : '';
      return { kind: 'skipped', reason: `blocked by the replay sandbox${what}` };
    }
    case 'ERR_REQUIRE_ESM':
      return { kind: 'skipped', reason: 'the package is an ES module, which needs Node 22.12 or newer to replay' };
    case 'ERR_REQUIRE_ASYNC_MODULE':
      return { kind: 'skipped', reason: 'the package uses top-level await, so it cannot be loaded for replay' };
    default:
      return undefined;
  }
}

const isModuleNamespace = (value: unknown): value is Record<string, unknown> => Object.prototype.toString.call(value) === '[object Module]';

/**
 * Where a recorded export path starts. For an ES module, an empty path or a
 * name it does not export means its default export (`slug()`, or a CommonJS
 * package's members through its default); otherwise the namespace itself.
 */
function exportBase(loaded: unknown, keyPath: readonly string[]): unknown {
  if (!isModuleNamespace(loaded)) return loaded;
  const first = keyPath[0];
  return first !== undefined && first in loaded ? loaded : loaded.default;
}

const UNANSWERED = 'the version under test asked a callback something that was not recorded';

/** The recorded arguments that differ least from `asked`, when there are any. */
function closestArgs(calls: readonly { args: Encoded[] }[], asked: Encoded[]): { closest?: Encoded[] } {
  let best: { args: Encoded[]; count: number } | undefined;
  for (const call of calls) {
    const count = diffValues({ $t: 'array', v: call.args }, { $t: 'array', v: asked }).length;
    if (!best || count < best.count) best = { args: call.args, count };
  }
  return best ? { closest: best.args } : {};
}

type AnyFunction = (...args: unknown[]) => unknown;

function withTimeout<T>(value: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`shadow-upgrade: call did not settle within ${ms}ms`)), ms);
    value.then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export class ReplaySession {
  private readonly modules = new Map<string, { ok: true; value: unknown } | { ok: false; error: unknown }>();
  private readonly live = new Map<string, unknown>();
  private readonly liveIds = new WeakMap<object, number>();
  private readonly requireFromSandbox: NodeJS.Require;
  private readonly encodeOptions: EncodeOptions;
  /** The first question a callback stand-in could not answer during the current call. */
  private unanswered: { callback: number; args: Encoded[]; closest?: Encoded[] } | undefined;
  /** The record being replayed, so callbacks registered earlier answer from its `laterCallbacks`. */
  private current: CallRecord | undefined;

  constructor(private readonly job: Pick<ReplayJob, 'installDir' | 'callTimeoutMs' | 'redaction'>) {
    this.requireFromSandbox = createRequire(path.join(job.installDir, 'package.json'));
    const redactor = job.redaction.enabled ? createRedactor({ extraKeys: job.redaction.extraKeys }) : undefined;
    this.encodeOptions = { redactor, liveRef: (value) => this.liveId(value) };
  }

  private liveId(value: object): number | undefined {
    return this.liveIds.get(value);
  }

  private loadModule(name: string): unknown {
    let entry = this.modules.get(name);
    if (!entry) {
      try {
        entry = { ok: true, value: this.requireFromSandbox(name) };
      } catch (error) {
        entry = { ok: false, error };
      }
      this.modules.set(name, entry);
    }
    if (!entry.ok) throw entry.error;
    return entry.value;
  }

  private outcomeOf(record: CallRecord, value: unknown): Outcome {
    if (isHandle(value)) {
      this.live.set(recordKey(record), value);
      if (!this.liveIds.has(value)) this.liveIds.set(value, record.id);
      const outcome: Extract<Outcome, { kind: 'handle' }> = { kind: 'handle', cls: handleClass(value) };
      if (typeof value === 'object') outcome.snapshot = encode(value, { ...SNAPSHOT_LIMITS, redactor: this.encodeOptions.redactor }).value;
      return outcome;
    }
    return { kind: 'return', value: encode(value, this.encodeOptions).value };
  }

  /** Reads the same property path again, e.g. `lib.defaults.format`. A missing parent throws like in the app. */
  private replayRead(record: CallRecord): Outcome {
    if (record.target.kind === 'result') {
      // A property of a library object returned earlier, e.g. `date.year`.
      const parentKey = recordKey({ session: record.session, id: record.target.parent });
      if (!this.live.has(parentKey)) return { kind: 'skipped', reason: 'depends on a library object that was not produced' };
      try {
        let value: unknown = this.live.get(parentKey);
        for (const key of record.target.path) value = (value as Record<string, unknown>)[key];
        if (isHandle(value)) return this.outcomeOf(record, value);
        return { kind: 'return', value: encodeRead(value, record.target.path, this.encodeOptions).value };
      } catch (error) {
        return notComparable(error) ?? { kind: 'throw', error: encode(error, this.encodeOptions).value };
      }
    }
    try {
      let value: unknown = exportBase(this.loadModule(record.target.module), record.target.path);
      for (const key of record.target.path) value = (value as Record<string, unknown>)[key];
      return { kind: 'return', value: encodeRead(value, record.target.path, this.encodeOptions).value };
    } catch (error) {
      return notComparable(error) ?? { kind: 'throw', error: encode(error, this.encodeOptions).value };
    }
  }

  /**
   * The function passed in place of a callback: it answers each question the
   * library asks with the answer recorded for the same arguments, in order,
   * and repeats an answer when asked the same thing again.
   */
  private callbackStandIn(record: CallRecord, id: number, live: (id: number) => unknown): (...args: unknown[]) => unknown {
    const log = record.callbacks?.[id];
    if (!log) throw new Error(`callback #${id} has no recorded answers`);
    // Keys and used answers per list of answers: the registering call's own, or a later call's.
    const keysOf = new WeakMap<object, string[]>();
    const usedOf = new WeakMap<object, Set<number>>();
    const encodeArgs = (args: unknown[]): Encoded[] => args.map((arg) => encode(arg, { ...this.encodeOptions, ...CALLBACK_ARG_LIMITS }).value);
    return (...args: unknown[]) => {
      // Registered earlier and called during a later call (`use()` then `parse()`):
      // answer from what it answered during that later call.
      const current = this.current;
      const later =
        current && current !== record && current.session === record.session
          ? current.laterCallbacks?.find((entry) => entry.record === record.id && entry.callback === id)
          : undefined;
      const calls = later?.calls ?? log.calls;
      let keys = keysOf.get(calls);
      if (!keys) {
        keys = calls.map((call) => JSON.stringify(call.args));
        keysOf.set(calls, keys);
      }
      let used = usedOf.get(calls);
      if (!used) {
        used = new Set<number>();
        usedOf.set(calls, used);
      }
      const asked = encodeArgs(args);
      const key = JSON.stringify(asked);
      let index = keys.findIndex((candidate, i) => !used.has(i) && candidate === key);
      if (index < 0) index = keys.indexOf(key);
      const call = calls[index];
      if (!call) {
        this.unanswered ??= { callback: id, args: asked, ...closestArgs(calls, asked) };
        throw new UnansweredCallback(UNANSWERED);
      }
      used.add(index);
      // An async callback answers with a promise that settles the way the recorded one did.
      if (call.async) return call.outcome.kind === 'throw' ? Promise.reject(decode(call.outcome.error, { live })) : Promise.resolve(decode(call.outcome.value, { live }));
      if (call.outcome.kind === 'throw') throw decode(call.outcome.error, { live });
      return decode(call.outcome.value, { live });
    };
  }

  async replay(record: CallRecord): Promise<Outcome> {
    if (!record.replayable) return { kind: 'skipped', reason: record.reason ?? 'not replayable' };
    if (record.read) return this.replayRead(record);

    const live = (id: number) => {
      const key = recordKey({ session: record.session, id });
      if (!this.live.has(key)) throw new MissingLiveObject(key);
      return this.live.get(key);
    };
    let args: unknown[];
    try {
      args = record.args.map((arg) => decode(arg, { live, callback: (id) => this.callbackStandIn(record, id, live) }));
    } catch (error) {
      const reason = error instanceof MissingLiveObject ? 'depends on a library object that was not produced' : `arguments cannot be rebuilt: ${(error as Error).message}`;
      return { kind: 'skipped', reason };
    }

    let base: unknown;
    if (record.target.kind === 'result') {
      const parentKey = recordKey({ session: record.session, id: record.target.parent });
      if (!this.live.has(parentKey)) return { kind: 'skipped', reason: 'depends on a library object that was not produced' };
      base = this.live.get(parentKey);
    }

    this.unanswered = undefined;
    this.current = record;
    let outcome: Outcome;
    try {
      outcome = await this.run(record, base, args);
    } finally {
      this.current = undefined;
    }
    // The library may have caught the error: whatever it did next is not comparable.
    return this.unanswered ? { kind: 'skipped', reason: UNANSWERED, asked: this.unanswered } : outcome;
  }

  private async run(record: CallRecord, base: unknown, args: unknown[]): Promise<Outcome> {
    try {
      if (record.target.kind === 'export') base = exportBase(this.loadModule(record.target.module), record.target.path);
      const keyPath = record.target.path;
      let holder: unknown = undefined;
      let fn: unknown = base;
      for (const key of keyPath) {
        holder = fn;
        fn = (fn as Record<string, unknown>)[key];
      }
      if (typeof fn !== 'function') {
        const label = keyPath.length > 0 ? keyPath.join('.') : 'module export';
        throw new TypeError(`${label} is not a function`);
      }
      let result: unknown = record.construct ? Reflect.construct(fn as new (...a: unknown[]) => unknown, args) : Reflect.apply(fn as AnyFunction, holder, args);
      if (record.async && result instanceof Promise) result = await withTimeout(result, this.job.callTimeoutMs);
      return this.outcomeOf(record, result);
    } catch (error) {
      return notComparable(error) ?? { kind: 'throw', error: encode(error, this.encodeOptions).value };
    }
  }
}

async function main(jobFile: string): Promise<void> {
  const job = JSON.parse(fs.readFileSync(jobFile, 'utf8')) as ReplayJob;
  // Library code may throw from timers or forget a rejection; keep replaying the other calls.
  process.on('uncaughtException', () => undefined);
  process.on('unhandledRejection', () => undefined);

  const session = new ReplaySession(job);
  const fd = fs.openSync(job.outFile, 'w');
  let batch: string[] = [];
  const flush = () => {
    if (batch.length === 0) return;
    fs.writeSync(fd, `${batch.join('\n')}\n`);
    batch = [];
  };
  for (const record of job.records) {
    const line: ReplayLine = { key: recordKey(record), outcome: await session.replay(record) };
    batch.push(JSON.stringify(line));
    if (batch.length >= 50) flush();
  }
  flush();
  fs.closeSync(fd);
}

if (require.main === module) {
  const jobFile = process.argv[2];
  if (!jobFile) {
    process.stderr.write('usage: worker.js <job.json>\n');
    process.exit(2);
  }
  main(jobFile).then(
    // Exit explicitly: library timers or sockets must not keep the worker alive.
    () => process.exit(0),
    (error: unknown) => {
      process.stderr.write(`${(error as Error)?.stack ?? String(error)}\n`);
      process.exit(1);
    },
  );
}
