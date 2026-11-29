import { createHash } from 'node:crypto';
import path from 'node:path';
import { captureCallsite } from '../callsite';
import { handleClass, isHandle, isNativePromise } from '../handles';
import { encode, encodeAll, encodeRead, type EncodeOptions, type Redactor } from '../serialize';
import type { CallRecord, Outcome, Target } from '../types';

export interface RecorderOptions {
  pkg: string;
  version: string;
  session: string;
  /** Receives every stored record. */
  sink: (record: CallRecord) => void;
  redactor?: Redactor;
  /** Maximum number of records stored by this recorder. */
  maxCalls?: number;
  /**
   * Share of top-level calls to record, from 0 (exclusive) to 1 (default: all).
   * Calls made on the result of a recorded call are always recorded, so every
   * recorded chain is complete.
   */
  sample?: number;
  /** Random numbers in [0, 1) for sampling (default: Math.random). */
  random?: () => number;
  /** Returns the application callsite of the current call. */
  callsite?: () => string | undefined;
  now?: () => number;
}

type AnyFunction = (...args: unknown[]) => unknown;
type Constructor = new (...args: unknown[]) => unknown;

const SNAPSHOT_LIMITS: EncodeOptions = { maxDepth: 4, maxItems: 50, maxString: 2000 };
const OWN_DIST = path.resolve(__dirname, '..');

/** Properties a proxy must return untouched (proxy invariant: non-configurable, non-writable data). */
function isFixedSlot(target: object, prop: string | symbol): boolean {
  const descriptor = Reflect.getOwnPropertyDescriptor(target, prop);
  return !!descriptor && descriptor.configurable === false && 'value' in descriptor && descriptor.writable === false;
}

/**
 * Reads that say nothing about the library: module-interop probes, promise
 * checks, and the built-in name and length of functions.
 */
const IGNORED_READS = new Set(['__esModule', 'then']);
const FUNCTION_BUILTINS = new Set(['name', 'length', 'caller', 'arguments']);

function isNamespace(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

/**
 * Wraps a module's exports in proxies that record every call made through
 * them, including calls on library objects returned by earlier calls.
 */
export class Recorder {
  private nextId = 1;
  private stored = 0;
  /** > 0 while the library is running, so its internal calls are not recorded. */
  private depth = 0;
  private readonly seen = new Set<string>();
  private readonly ids = new WeakMap<object, number>();
  private readonly proxyOf = new WeakMap<object, object>();
  private readonly rawOf = new WeakMap<object, object>();
  private readonly exportProxies = new WeakMap<object, Map<string, object>>();
  private readonly methodProxies = new WeakMap<object, Map<string | symbol, { fn: AnyFunction; proxy: AnyFunction }>>();
  private readonly maxCalls: number;
  private readonly sample: number;
  private readonly random: () => number;
  private readonly callsite: () => string | undefined;
  private readonly now: () => number;

  constructor(private readonly options: RecorderOptions) {
    this.maxCalls = options.maxCalls ?? 20_000;
    this.sample = options.sample ?? 1;
    this.random = options.random ?? Math.random;
    this.callsite = options.callsite ?? (() => captureCallsite({ ignoreDirs: [OWN_DIST] }));
    this.now = options.now ?? Date.now;
  }

  /** Number of records stored so far. */
  get count(): number {
    return this.stored;
  }

  /** Returns a recording proxy for the exports of `moduleName` (e.g. `dayjs` or `lodash/fp`). */
  wrapModule<T>(exports: T, moduleName: string): T {
    if ((typeof exports !== 'object' && typeof exports !== 'function') || exports === null) return exports;
    return this.exportProxy(exports as object, moduleName, []) as T;
  }

  /** The original object behind one of our proxies. */
  unwrap<T>(value: T): T {
    if ((typeof value === 'object' && value !== null) || typeof value === 'function') {
      return (this.rawOf.get(value as object) as T | undefined) ?? value;
    }
    return value;
  }

  private exportProxy(target: object, moduleName: string, keyPath: string[]): object {
    const key = `${moduleName}\0${keyPath.join('\0')}`;
    let byKey = this.exportProxies.get(target);
    if (!byKey) {
      byKey = new Map();
      this.exportProxies.set(target, byKey);
    }
    const cached = byKey.get(key);
    if (cached) return cached;

    const recordTarget: Target = { kind: 'export', module: moduleName, path: keyPath };
    const self = this;
    const proxy: object = new Proxy(target, {
      get(raw, prop) {
        const value: unknown = Reflect.get(raw, prop, raw);
        if (typeof prop === 'symbol' || prop === 'prototype' || prop === 'constructor' || prop === '__proto__') return value;
        const followed = typeof value === 'function' || (isNamespace(value) && keyPath.length < 4);
        if (!followed) {
          if (!(typeof raw === 'function' && FUNCTION_BUILTINS.has(prop))) self.recordRead(moduleName, [...keyPath, prop], value);
          return value;
        }
        if (isFixedSlot(raw, prop)) return value;
        return self.exportProxy(value as object, moduleName, [...keyPath, prop]);
      },
      set(raw, prop, value) {
        return Reflect.set(raw, prop, value, raw);
      },
      apply(raw, thisArg, args) {
        return self.invoke(recordTarget, raw as AnyFunction, thisArg, args, false);
      },
      construct(raw, args, newTarget) {
        return self.invoke(recordTarget, raw as AnyFunction, undefined, args, true, newTarget === proxy ? raw : newTarget) as object;
      },
    });
    this.rawOf.set(proxy, target);
    byKey.set(key, proxy);
    return proxy;
  }

  private wrapHandle(raw: object, id: number): object {
    const existing = this.proxyOf.get(raw);
    if (existing) return existing;
    const self = this;
    const proxy: object = new Proxy(raw, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value !== 'function' || prop === 'constructor' || isFixedSlot(target, prop)) return value;
        return self.methodProxy(target, proxy, prop, value as AnyFunction, id);
      },
      set(target, prop, value) {
        return Reflect.set(target, prop, value, target);
      },
      apply(target, thisArg, args) {
        return self.invoke({ kind: 'result', parent: id, path: [] }, target as AnyFunction, thisArg, args, false);
      },
      construct(target, args, newTarget) {
        return self.invoke({ kind: 'result', parent: id, path: [] }, target as AnyFunction, undefined, args, true, newTarget === proxy ? target : newTarget) as object;
      },
    });
    this.proxyOf.set(raw, proxy);
    this.rawOf.set(proxy, raw);
    this.ids.set(raw, id);
    this.ids.set(proxy, id);
    return proxy;
  }

  /** A stable wrapper for a method of a handle that runs with the real object as `this`. */
  private methodProxy(raw: object, handle: object, prop: string | symbol, fn: AnyFunction, id: number): AnyFunction {
    let byProp = this.methodProxies.get(raw);
    if (!byProp) {
      byProp = new Map();
      this.methodProxies.set(raw, byProp);
    }
    const cached = byProp.get(prop);
    if (cached && cached.fn === fn) return cached.proxy;

    const self = this;
    const wrapper = new Proxy(fn, {
      apply(method, thisArg, args) {
        const receiver = thisArg === handle ? raw : thisArg;
        // Symbol-keyed methods (iterators, toPrimitive) are passed through: they cannot be addressed in a recording.
        if (typeof prop === 'symbol') return Reflect.apply(method, self.unwrap(receiver), args);
        return self.invoke({ kind: 'result', parent: id, path: [prop] }, method, receiver, args, false);
      },
    });
    byProp.set(prop, { fn, proxy: wrapper });
    return wrapper;
  }

  private encodeOptions(): EncodeOptions {
    return { redactor: this.options.redactor, liveRef: (value) => this.ids.get(value) };
  }

  private invoke(target: Target, fn: AnyFunction, thisArg: unknown, args: unknown[], construct: boolean, newTarget?: unknown): unknown {
    const rawThis = this.unwrap(thisArg);
    // Only top-level arguments are unwrapped: copying containers would break libraries that mutate them.
    const rawArgs = args.map((arg) => this.unwrap(arg));
    const call = () =>
      construct
        ? Reflect.construct(fn as unknown as Constructor, rawArgs, (newTarget ?? fn) as Constructor)
        : Reflect.apply(fn, rawThis, rawArgs);

    if (this.depth > 0 || this.stored >= this.maxCalls) return call();
    // Sampling happens at the start of a chain. A call that is not sampled returns
    // the raw result, so the calls the app makes on it are not recorded either.
    if (target.kind === 'export' && this.sample < 1 && this.random() >= this.sample) return call();

    const id = this.nextId++;
    const encodedArgs = encodeAll(args, this.encodeOptions());
    const record: CallRecord = {
      v: 1,
      id,
      session: this.options.session,
      pkg: this.options.pkg,
      version: this.options.version,
      target,
      construct,
      async: false,
      args: encodedArgs.values,
      outcome: { kind: 'skipped', reason: 'pending' },
      replayable: !encodedArgs.flags.opaque,
      exact: !encodedArgs.flags.lossy && !encodedArgs.flags.redacted,
      time: this.now(),
    };
    if (!record.replayable) record.reason = 'arguments contain functions or promises';
    const site = this.callsite();
    if (site) record.callsite = site;

    let result: unknown;
    this.depth++;
    try {
      result = call();
    } catch (error) {
      this.depth--;
      this.store(record, { kind: 'throw', error: encode(error, this.encodeOptions()).value });
      throw error;
    }
    this.depth--;

    if (!construct && isNativePromise(result)) {
      record.async = true;
      return result.then(
        (value) => {
          this.store(record, this.outcomeOf(value));
          return this.present(id, value);
        },
        (error: unknown) => {
          this.store(record, { kind: 'throw', error: encode(error, this.encodeOptions()).value });
          throw error;
        },
      );
    }

    this.store(record, this.outcomeOf(result));
    return this.present(id, result);
  }

  /** Records a value the app read from the exports, e.g. `lib.VERSION` or `lib.defaults.format`. */
  private recordRead(moduleName: string, keyPath: string[], value: unknown): void {
    if (this.depth > 0 || this.stored >= this.maxCalls) return;
    // A property that does not exist tells nothing; one that disappears later shows up as a change.
    if (value === undefined || IGNORED_READS.has(keyPath[keyPath.length - 1] ?? '')) return;
    if (this.sample < 1 && this.random() >= this.sample) return;
    const record: CallRecord = {
      v: 1,
      id: this.nextId++,
      session: this.options.session,
      pkg: this.options.pkg,
      version: this.options.version,
      target: { kind: 'export', module: moduleName, path: keyPath },
      read: true,
      construct: false,
      async: false,
      args: [],
      outcome: { kind: 'skipped', reason: 'pending' },
      replayable: true,
      exact: true,
      time: this.now(),
    };
    const site = this.callsite();
    if (site) record.callsite = site;
    this.store(record, { kind: 'return', value: encodeRead(value, keyPath, this.encodeOptions()).value });
  }

  private outcomeOf(value: unknown): Outcome {
    const raw = this.unwrap(value);
    if (isHandle(raw)) {
      const outcome: Extract<Outcome, { kind: 'handle' }> = { kind: 'handle', cls: handleClass(raw) };
      if (typeof raw === 'object') {
        outcome.snapshot = encode(raw, { ...SNAPSHOT_LIMITS, redactor: this.options.redactor }).value;
      }
      return outcome;
    }
    return { kind: 'return', value: encode(raw, this.encodeOptions()).value };
  }

  /** What the application receives: handles come back wrapped so calls on them are recorded too. */
  private present(id: number, value: unknown): unknown {
    const raw = this.unwrap(value);
    return isHandle(raw) ? this.wrapHandle(raw, id) : value;
  }

  private store(record: CallRecord, outcome: Outcome): void {
    record.outcome = outcome;
    if (outcome.kind === 'return' || outcome.kind === 'throw') {
      // Identical calls from the same line with identical results add nothing; keep one of them.
      const key = createHash('sha1')
        .update(JSON.stringify([record.target, record.construct, record.args, outcome, record.callsite]))
        .digest('base64');
      if (this.seen.has(key)) return;
      this.seen.add(key);
    }
    if (this.stored >= this.maxCalls) return;
    this.stored++;
    this.options.sink(record);
  }
}
