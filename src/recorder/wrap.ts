import { createHash } from 'node:crypto';
import path from 'node:path';
import { captureCallsite } from '../callsite';
import { handleClass, isHandle, isNativePromise } from '../handles';
import { CALLBACK_ARG_LIMITS, encode, encodeAll, encodeRead, type EncodeOptions, type Redactor } from '../serialize';
import { RECORDING_FORMAT, type CallbackInvocation, type CallbackLog, type CallRecord, type Encoded, type Outcome, type Target } from '../types';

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
/** More invocations than this make a call unreplayable: the log would be huge. */
export const MAX_CALLBACK_CALLS = 1000;
/** Options objects and arrays larger than this are passed as they are, not searched for callbacks. */
const MAX_NESTED_CALLBACK_KEYS = 100;
/** How deep inside an argument app functions are found: `arg.a.b.fn` is depth 3. */
const MAX_NESTED_CALLBACK_DEPTH = 3;

/** A callback whose invocations are being logged for one running call. */
interface ActiveCallback {
  log: CallbackLog;
  /** Shared by all callbacks of the call: why it cannot be replayed faithfully. */
  state: { problem?: string; inexact: boolean; pending: number };
}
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
  /** One stable stand-in per app function, so the library sees the same function every time. */
  private readonly callbackProxies = new WeakMap<object, AnyFunction>();
  /** Argument copies made by withCallbacks, and the callback stand-ins inside them. */
  private readonly nestedCallbacks = new WeakMap<object, unknown[]>();
  /** For each app function: the calls currently logging it (innermost last). */
  private readonly activeCallbacks = new WeakMap<object, ActiveCallback[]>();
  /** For each app function passed as a callback: the call that registered it, and its index there. */
  private readonly registeredBy = new WeakMap<object, { record: number; callback: number }>();
  /**
   * The recorded call running right now, with the logs of callbacks that earlier
   * calls registered and the library calls again during it.
   */
  private running: { record: CallRecord; state: ActiveCallback['state']; logs: Map<string, ActiveCallback> } | undefined;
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
        if (typeof prop === 'symbol' || prop === 'constructor' || prop === '__proto__') return value;
        if (typeof value !== 'function') return self.recordHandleRead(id, prop, value, isFixedSlot(target, prop));
        if (isFixedSlot(target, prop)) return value;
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
    // Sampling happens at the start of a chain. A call that is not sampled returns
    // the raw result, so the calls the app makes on it are not recorded either.
    const recording =
      this.depth === 0 && this.stored < this.maxCalls && !(target.kind === 'export' && this.sample < 1 && this.random() >= this.sample);
    // Top-level arguments are unwrapped. Containers are left alone (libraries may
    // mutate them), except that a recorded call gets a copy of an options object
    // whose functions are replaced by callback stand-ins (see withCallbacks).
    const rawArgs = args.map((arg) => this.passArg(arg, recording));
    const call = () =>
      construct
        ? Reflect.construct(fn as unknown as Constructor, rawArgs, (newTarget ?? fn) as Constructor)
        : Reflect.apply(fn, rawThis, rawArgs);

    if (!recording) return call();

    const id = this.nextId++;
    // App functions among the arguments become callbacks: { $t: 'callback', id } plus a log of their calls.
    const callbackIds = new Map<object, number>();
    for (const arg of rawArgs) {
      const inside = typeof arg === 'object' && arg !== null ? this.nestedCallbacks.get(arg) : undefined;
      for (const proxy of inside ?? [arg]) {
        const original = this.isCallbackProxy(proxy) ? this.rawOf.get(proxy) : undefined;
        if (original && !callbackIds.has(original)) callbackIds.set(original, callbackIds.size);
      }
    }
    // Promises among the arguments are watched, not replaced: the library gets the
    // original, and the placeholder is filled in when it settles.
    const promises = { pending: 0, inexact: false, closed: false };
    const watchPromise = (promise: object): Extract<Encoded, { $t: 'promise' }> | undefined => {
      if (!isNativePromise(promise)) return undefined;
      const placeholder: Extract<Encoded, { $t: 'promise' }> = { $t: 'promise' };
      promises.pending++;
      promise.then(
        (value) => {
          promises.pending--;
          // Settled after the record was stored: too late to change it.
          if (promises.closed) return;
          const encoded = encode(value, this.encodeOptions());
          if (encoded.flags.lossy || encoded.flags.redacted) promises.inexact = true;
          // A promise of a function cannot be rebuilt; leaving `settled` out keeps it unreplayable.
          if (!encoded.flags.opaque) placeholder.settled = { kind: 'return', value: encoded.value };
        },
        (error: unknown) => {
          promises.pending--;
          if (promises.closed) return;
          placeholder.settled = { kind: 'throw', error: encode(error, this.encodeOptions()).value };
        },
      );
      return placeholder;
    };
    const placeholders: Extract<Encoded, { $t: 'promise' }>[] = [];
    const encodedArgs = encodeAll(args, {
      ...this.encodeOptions(),
      callbackRef: (value) => callbackIds.get(this.unwrap(value)),
      promiseRef: (promise) => {
        const placeholder = watchPromise(promise);
        if (placeholder) placeholders.push(placeholder);
        return placeholder;
      },
    });
    const record: CallRecord = {
      v: RECORDING_FORMAT,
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

    const stopLogging = this.logCallbacks(record, [...callbackIds.keys()]);
    // Callbacks registered by earlier calls (`use({ renderer })`) that the library calls during this one.
    const later: NonNullable<Recorder['running']> = { record, state: { inexact: false, pending: 0 }, logs: new Map() };
    const finish = (outcome: Outcome) => {
      stopLogging();
      if (later.state.pending > 0) later.state.problem ??= "a callback's promise had not settled when the call finished";
      if (later.state.problem) {
        record.replayable = false;
        record.reason = later.state.problem;
      }
      if (later.state.inexact) record.exact = false;
      promises.closed = true;
      if (record.replayable && placeholders.some((placeholder) => !placeholder.settled)) {
        record.replayable = false;
        record.reason = promises.pending > 0 ? 'a promise argument had not settled when the call finished' : 'a promise argument resolved to a function or promise';
      }
      if (promises.inexact) record.exact = false;
      this.store(record, outcome);
    };

    let result: unknown;
    const previous = this.running;
    this.running = later;
    this.depth++;
    try {
      result = call();
    } catch (error) {
      this.depth--;
      this.running = previous;
      finish({ kind: 'throw', error: encode(error, this.encodeOptions()).value });
      throw error;
    }
    this.depth--;
    this.running = previous;

    if (!construct && isNativePromise(result)) {
      record.async = true;
      return result.then(
        (value) => {
          finish(this.outcomeOf(value));
          return this.present(id, value);
        },
        (error: unknown) => {
          finish({ kind: 'throw', error: encode(error, this.encodeOptions()).value });
          throw error;
        },
      );
    }

    finish(this.outcomeOf(result));
    return this.present(id, result);
  }

  /** Records a value the app read from the exports, e.g. `lib.VERSION` or `lib.defaults.format`. */
  private recordRead(moduleName: string, keyPath: string[], value: unknown): void {
    if (this.depth > 0 || this.stored >= this.maxCalls) return;
    // A property that does not exist tells nothing; one that disappears later shows up as a change.
    if (value === undefined || IGNORED_READS.has(keyPath[keyPath.length - 1] ?? '')) return;
    if (this.sample < 1 && this.random() >= this.sample) return;
    const record: CallRecord = {
      v: RECORDING_FORMAT,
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

  /**
   * Records a value the app read from a library object, e.g. `date.year` or
   * `parse(url).searchParams`, and returns what the app gets: a value that is
   * itself a library object comes back wrapped, so calls on it are recorded too.
   * Sampling was decided at the start of the chain, so it is not rolled again.
   */
  private recordHandleRead(parent: number, prop: string, value: unknown, fixed: boolean): unknown {
    if (this.depth > 0 || this.stored >= this.maxCalls) return value;
    if (value === undefined || IGNORED_READS.has(prop)) return value;
    const record: CallRecord = {
      v: RECORDING_FORMAT,
      id: this.nextId++,
      session: this.options.session,
      pkg: this.options.pkg,
      version: this.options.version,
      target: { kind: 'result', parent, path: [prop] },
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
    if (isHandle(value)) {
      this.store(record, this.outcomeOf(value));
      // A proxy must return a non-configurable, read-only property as it is.
      return fixed ? value : this.present(record.id, value);
    }
    this.store(record, { kind: 'return', value: encodeRead(value, [prop], this.encodeOptions()).value });
    return value;
  }

  /**
   * What the library receives for an argument: the raw object behind our
   * proxies, or for a function from the app, its stable logging stand-in.
   */
  private passArg(arg: unknown, copyContainers = false): unknown {
    const raw = this.unwrap(arg);
    if (typeof raw === 'object' && raw !== null) return (copyContainers && !this.ids.has(raw) && this.withCallbacks(raw)) || raw;
    if (typeof raw !== 'function' || this.ids.has(raw)) return raw;
    // A library function handed back to the library runs as itself, never as a callback stand-in.
    const fromLibrary = arg !== raw && !this.callbackProxies.has(raw);
    return fromLibrary ? raw : this.callbackProxy(raw as AnyFunction);
  }

  private isCallbackProxy(value: unknown): value is AnyFunction {
    const original = typeof value === 'function' ? this.rawOf.get(value) : undefined;
    return !!original && this.callbackProxies.get(original) === value;
  }

  /**
   * For an options object or array holding app functions (`{ key: fn }`,
   * `[step1, step2]`, or up to 3 levels down: `{ hooks: { onDay: fn } }`): a
   * copy with those functions replaced by their logging stand-ins, so they are
   * replayed like top-level callbacks. Only plain containers with data
   * properties on the way to a function are copied; the app's own objects are
   * never changed. Returns undefined when there is nothing to replace.
   */
  private withCallbacks(raw: object, depth = 1): object | undefined {
    const isArray = Array.isArray(raw);
    const proto: unknown = Object.getPrototypeOf(raw);
    if (isArray ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return undefined;
    const keys = Reflect.ownKeys(raw).filter((key) => !(isArray && key === 'length'));
    if (keys.length === 0 || keys.length > MAX_NESTED_CALLBACK_KEYS) return undefined;
    const descriptors = keys.map((key) => [key, Reflect.getOwnPropertyDescriptor(raw, key)] as const);
    // A getter could have side effects and an accessor cannot be copied faithfully.
    if (descriptors.some(([, d]) => !d || !('value' in d))) return undefined;
    const inside: unknown[] = [];
    const passed = descriptors.map(([key, d]) => {
      const original: unknown = d?.value;
      if (typeof original === 'function') {
        const value = this.passArg(original);
        if (this.isCallbackProxy(value)) inside.push(value);
        return [key, { ...d, value }] as const;
      }
      // `{ hooks: { onDay: fn } }`: copy the containers on the way to a function, a few levels deep.
      if (depth < MAX_NESTED_CALLBACK_DEPTH && typeof original === 'object' && original !== null && !this.ids.has(original)) {
        const copy = this.withCallbacks(this.unwrap(original), depth + 1);
        if (copy) {
          inside.push(...(this.nestedCallbacks.get(copy) ?? []));
          return [key, { ...d, value: copy }] as const;
        }
      }
      return [key, d] as const;
    });
    if (inside.length === 0) return undefined;
    const copy: object = isArray ? new Array((raw as unknown[]).length) : Object.create(proto as object | null);
    for (const [key, d] of passed) Object.defineProperty(copy, key, d as PropertyDescriptor);
    if (Object.isFrozen(raw)) Object.freeze(copy);
    else if (Object.isSealed(raw)) Object.seal(copy);
    else if (!Object.isExtensible(raw)) Object.preventExtensions(copy);
    this.nestedCallbacks.set(copy, inside);
    return copy;
  }

  private callbackProxy(fn: AnyFunction): AnyFunction {
    const existing = this.callbackProxies.get(fn);
    if (existing) return existing;
    const self = this;
    // A Proxy keeps name, length, prototype and `new` working exactly like the original.
    const proxy = new Proxy(fn, {
      apply(target, thisArg, args) {
        const stack = self.activeCallbacks.get(target);
        const active = stack?.[stack.length - 1] ?? self.laterLog(target);
        return active ? self.runLogged(active, target, thisArg, args) : Reflect.apply(target, thisArg, args);
      },
    });
    this.callbackProxies.set(fn, proxy);
    this.rawOf.set(proxy, fn);
    return proxy;
  }

  /**
   * The log for a callback that an earlier call registered, when the library
   * calls it during the recorded call running now: kept in that call's
   * `laterCallbacks`, under where the callback was registered.
   */
  private laterLog(original: object): ActiveCallback | undefined {
    const running = this.running;
    const registered = this.registeredBy.get(original);
    if (!running || !registered || registered.record === running.record.id) return undefined;
    const key = `${registered.record}:${registered.callback}`;
    let active = running.logs.get(key);
    if (!active) {
      const log = { record: registered.record, callback: registered.callback, calls: [] };
      (running.record.laterCallbacks ??= []).push(log);
      active = { log, state: running.state };
      running.logs.set(key, active);
    }
    return active;
  }

  /** Starts logging the given callbacks into the record; returns the function that stops it. */
  private logCallbacks(record: CallRecord, originals: object[]): () => void {
    if (originals.length === 0) return () => undefined;
    // Remembered so later calls that use these callbacks can say where they came from.
    originals.forEach((original, callback) => this.registeredBy.set(original, { record: record.id, callback }));
    const state: ActiveCallback['state'] = { inexact: false, pending: 0 };
    const logs = originals.map((original) => {
      const active: ActiveCallback = { log: { calls: [] }, state };
      const stack = this.activeCallbacks.get(original) ?? [];
      stack.push(active);
      this.activeCallbacks.set(original, stack);
      return active;
    });
    record.callbacks = logs.map((active) => active.log);
    return () => {
      originals.forEach((original, i) => {
        const stack = this.activeCallbacks.get(original);
        const at = stack?.lastIndexOf(logs[i] as ActiveCallback) ?? -1;
        if (stack && at >= 0) stack.splice(at, 1);
      });
      // The library did not wait for a promise a callback returned: its answer is unknown.
      if (state.pending > 0) state.problem ??= "a callback's promise had not settled when the call finished";
      if (state.problem) {
        record.replayable = false;
        record.reason = state.problem;
      }
      if (state.inexact) record.exact = false;
    };
  }

  /** Runs an app callback for the library and logs what it was asked and what it answered. */
  private runLogged(active: ActiveCallback, fn: AnyFunction, thisArg: unknown, args: unknown[]): unknown {
    const { log, state } = active;
    if (log.calls.length >= MAX_CALLBACK_CALLS) {
      state.problem ??= `a callback was called more than ${MAX_CALLBACK_CALLS} times`;
      return Reflect.apply(fn, thisArg, args);
    }
    const encodedArgs = args.map((arg) => encode(arg, { ...this.encodeOptions(), ...CALLBACK_ARG_LIMITS }).value);
    const answer = (value: unknown): CallbackInvocation['outcome'] => {
      const encoded = encode(value, this.encodeOptions());
      if (encoded.flags.opaque) state.problem ??= 'a callback returned a function or promise';
      if (encoded.flags.lossy || encoded.flags.redacted) state.inexact = true;
      return { kind: 'return', value: encoded.value };
    };
    try {
      const result = Reflect.apply(fn, thisArg, args);
      if (isNativePromise(result)) {
        // An async callback: its answer is how the promise settles. Our handlers are
        // attached before the library can await it, so the answer is logged first.
        // The library still gets the original promise, rejection included.
        const invocation: CallbackInvocation = { args: encodedArgs, outcome: { kind: 'return', value: null }, async: true };
        log.calls.push(invocation);
        state.pending++;
        result.then(
          (value) => {
            state.pending--;
            invocation.outcome = answer(value);
          },
          (error: unknown) => {
            state.pending--;
            invocation.outcome = { kind: 'throw', error: encode(error, this.encodeOptions()).value };
          },
        );
        return result;
      }
      log.calls.push({ args: encodedArgs, outcome: answer(result) });
      return result;
    } catch (error) {
      log.calls.push({ args: encodedArgs, outcome: { kind: 'throw', error: encode(error, this.encodeOptions()).value } });
      throw error;
    }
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
        .update(JSON.stringify([record.target, record.construct, record.args, record.callbacks, record.laterCallbacks, outcome, record.callsite]))
        .digest('base64');
      if (this.seen.has(key)) return;
      this.seen.add(key);
    }
    if (this.stored >= this.maxCalls) return;
    this.stored++;
    this.options.sink(record);
  }
}
