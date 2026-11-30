import type { Encoded, Tagged } from '../types';

export interface Redactor {
  /** True when the value stored under this object key must not be recorded. */
  key(name: string): boolean;
  /** True when this string looks like a secret. */
  value(text: string): boolean;
}

/**
 * Limits for the arguments the library passes to a callback. They only have to
 * identify the invocation at replay, and libraries often pass the whole
 * collection on every call, so they are kept small. Recorder and replay must
 * use the same limits.
 */
export const CALLBACK_ARG_LIMITS = { maxDepth: 4, maxItems: 50, maxString: 2000 } as const;

export interface EncodeOptions {
  /** Maximum nesting depth before values are replaced by `truncated`. */
  maxDepth?: number;
  /** Maximum entries kept per array, object, map or set. */
  maxItems?: number;
  /** Maximum string length kept. */
  maxString?: number;
  /** Maximum bytes kept for binary data. */
  maxBytes?: number;
  redactor?: Redactor;
  /** Returns the call id of a live library object, if the value is one. */
  liveRef?: (value: object) => number | undefined;
  /** Returns the callback index of an app function whose calls are being recorded. */
  callbackRef?: (fn: object) => number | undefined;
  /**
   * For a promise whose settling the caller watches: the placeholder to store,
   * which the caller fills in later. Without it, a promise makes the value opaque.
   */
  promiseRef?: (promise: object) => Extract<Encoded, { $t: 'promise' }> | undefined;
}

export interface EncodeFlags {
  /** The value contains something that cannot be reconstructed (functions, promises). */
  opaque: boolean;
  /** Something was redacted. */
  redacted: boolean;
  /** The encoding is an approximation (truncated, getters skipped, class instance flattened). */
  lossy: boolean;
}

export interface EncodeResult {
  value: Encoded;
  flags: EncodeFlags;
}

const DEFAULTS = {
  maxDepth: 12,
  maxItems: 500,
  maxString: 10_000,
  maxBytes: 64 * 1024,
};

const toTag = (value: unknown): string => Object.prototype.toString.call(value);

class Encoder {
  readonly flags: EncodeFlags = { opaque: false, redacted: false, lossy: false };
  private readonly ancestors: object[] = [];
  private readonly maxDepth: number;
  private readonly maxItems: number;
  private readonly maxString: number;
  private readonly maxBytes: number;

  constructor(private readonly options: EncodeOptions) {
    this.maxDepth = options.maxDepth ?? DEFAULTS.maxDepth;
    this.maxItems = options.maxItems ?? DEFAULTS.maxItems;
    this.maxString = options.maxString ?? DEFAULTS.maxString;
    this.maxBytes = options.maxBytes ?? DEFAULTS.maxBytes;
  }

  encode(value: unknown, depth: number): Encoded {
    switch (typeof value) {
      case 'undefined':
        return { $t: 'undefined' };
      case 'boolean':
        return value;
      case 'number':
        return encodeNumber(value);
      case 'bigint':
        return { $t: 'bigint', v: value.toString() };
      case 'string':
        return this.encodeString(value);
      case 'symbol':
        return { $t: 'symbol', v: value.description ?? '' };
      case 'function': {
        const id = this.options.liveRef?.(value);
        if (id !== undefined) return { $t: 'live', id };
        const callback = this.options.callbackRef?.(value);
        if (callback !== undefined) return { $t: 'callback', id: callback };
        this.flags.opaque = true;
        return { $t: 'function', name: value.name };
      }
      default:
        if (value === null) return null;
        try {
          return this.encodeObject(value as object, depth);
        } catch {
          // Exotic objects (revoked proxies, hostile getters on Error) must not break recording.
          this.flags.lossy = true;
          return { $t: 'truncated' };
        }
    }
  }

  private encodeString(value: string): Encoded {
    if (this.options.redactor?.value(value)) {
      this.flags.redacted = true;
      return { $t: 'redacted' };
    }
    if (value.length > this.maxString) {
      this.flags.lossy = true;
      return value.slice(0, this.maxString);
    }
    return value;
  }

  private encodeObject(value: object, depth: number): Encoded {
    const id = this.options.liveRef?.(value);
    if (id !== undefined) return { $t: 'live', id };

    const index = this.ancestors.indexOf(value);
    if (index !== -1) return { $t: 'cycle', up: this.ancestors.length - index };

    if (depth >= this.maxDepth) {
      this.flags.lossy = true;
      return { $t: 'truncated' };
    }

    const tag = toTag(value);
    switch (tag) {
      case '[object Date]': {
        const time = Date.prototype.getTime.call(value);
        return { $t: 'date', v: Number.isNaN(time) ? null : time };
      }
      case '[object RegExp]': {
        const re = value as RegExp;
        return { $t: 'regexp', source: re.source, flags: re.flags };
      }
      case '[object Promise]': {
        const watched = this.options.promiseRef?.(value as object);
        if (watched) return watched;
        this.flags.opaque = true;
        return { $t: 'promise' };
      }
      case '[object WeakMap]':
      case '[object WeakSet]':
      case '[object WeakRef]':
        this.flags.opaque = true;
        return { $t: 'object', v: {}, cls: tag.slice(8, -1) };
      default:
        break;
    }

    if (value instanceof Error || tag === '[object Error]') {
      return this.encodeError(value as Error, depth);
    }
    if (value instanceof ArrayBuffer) {
      return this.encodeBytes(new Uint8Array(value), 'ArrayBuffer');
    }
    if (ArrayBuffer.isView(value)) {
      const view = value as ArrayBufferView;
      const cls = Buffer.isBuffer(view) ? 'Buffer' : (view.constructor?.name ?? 'Uint8Array');
      return this.encodeBytes(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), cls);
    }

    this.ancestors.push(value);
    try {
      if (Array.isArray(value)) return this.encodeArray(value, depth);
      if (tag === '[object Map]') return this.encodeMap(value as Map<unknown, unknown>, depth);
      if (tag === '[object Set]') return this.encodeSet(value as Set<unknown>, depth);
      return this.encodePlain(value, depth);
    } finally {
      this.ancestors.pop();
    }
  }

  private encodeError(error: Error, depth: number): Encoded {
    const encoded: Extract<Tagged, { $t: 'error' }> = {
      $t: 'error',
      name: typeof error.name === 'string' ? error.name : 'Error',
      message: typeof error.message === 'string' ? error.message : String(error.message),
    };
    const code = (error as { code?: unknown }).code;
    if (code !== undefined) encoded.code = this.encode(code, depth + 1);
    return encoded;
  }

  private encodeBytes(bytes: Uint8Array, cls: string): Encoded {
    let kept = bytes;
    if (bytes.byteLength > this.maxBytes) {
      this.flags.lossy = true;
      kept = bytes.subarray(0, this.maxBytes);
    }
    return { $t: 'bytes', cls, v: Buffer.from(kept.buffer, kept.byteOffset, kept.byteLength).toString('base64') };
  }

  private encodeArray(value: unknown[], depth: number): Encoded {
    const length = Math.min(value.length, this.maxItems);
    if (value.length > length) this.flags.lossy = true;
    const items: Encoded[] = new Array(length);
    for (let i = 0; i < length; i++) {
      // Holes read as undefined, which is what callers observe as well.
      items[i] = this.encode(value[i], depth + 1);
    }
    return { $t: 'array', v: items };
  }

  private encodeMap(value: Map<unknown, unknown>, depth: number): Encoded {
    const entries: Array<[Encoded, Encoded]> = [];
    for (const [k, v] of value) {
      if (entries.length >= this.maxItems) {
        this.flags.lossy = true;
        break;
      }
      entries.push([this.encode(k, depth + 1), this.encode(v, depth + 1)]);
    }
    return { $t: 'map', v: entries };
  }

  private encodeSet(value: Set<unknown>, depth: number): Encoded {
    const items: Encoded[] = [];
    for (const item of value) {
      if (items.length >= this.maxItems) {
        this.flags.lossy = true;
        break;
      }
      items.push(this.encode(item, depth + 1));
    }
    return { $t: 'set', v: items };
  }

  private encodePlain(value: object, depth: number): Encoded {
    const proto: unknown = Object.getPrototypeOf(value);
    let cls: string | undefined;
    if (proto !== null && proto !== Object.prototype) {
      const ctor = (proto as { constructor?: { name?: unknown } }).constructor;
      cls = typeof ctor?.name === 'string' && ctor.name !== '' ? ctor.name : 'Object';
      // A class instance is flattened to its own data; methods are lost.
      this.flags.lossy = true;
    }

    const out: { [key: string]: Encoded } = {};
    const keys = Object.keys(value);
    if (keys.length > this.maxItems) this.flags.lossy = true;
    const count = Math.min(keys.length, this.maxItems);
    for (let i = 0; i < count; i++) {
      const key = keys[i] as string;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor) continue;
      if (this.options.redactor?.key(key)) {
        this.flags.redacted = true;
        out[key] = { $t: 'redacted' };
      } else if (descriptor.get || descriptor.set) {
        // Never run getters: they may have side effects.
        this.flags.lossy = true;
        out[key] = { $t: 'accessor' };
      } else {
        out[key] = this.encode(descriptor.value, depth + 1);
      }
    }
    return cls === undefined ? { $t: 'object', v: out } : { $t: 'object', v: out, cls };
  }
}

function encodeNumber(value: number): Encoded {
  if (Number.isNaN(value)) return { $t: 'number', v: 'NaN' };
  if (value === Infinity) return { $t: 'number', v: 'Infinity' };
  if (value === -Infinity) return { $t: 'number', v: '-Infinity' };
  if (Object.is(value, -0)) return { $t: 'number', v: '-0' };
  return value;
}

/** Encodes any value into a JSON-safe structure. Never throws and never runs getters. */
export function encode(value: unknown, options: EncodeOptions = {}): EncodeResult {
  const encoder = new Encoder(options);
  const encoded = encoder.encode(value, 0);
  return { value: encoded, flags: encoder.flags };
}

/** Encodes several values (e.g. call arguments) sharing one set of flags. */
export function encodeAll(values: readonly unknown[], options: EncodeOptions = {}): { values: Encoded[]; flags: EncodeFlags } {
  const encoder = new Encoder(options);
  const encoded = values.map((value) => encoder.encode(value, 0));
  return { values: encoded, flags: encoder.flags };
}

/**
 * Encodes a value read from a property path, e.g. `lib.settings.password`.
 * The value has no object key of its own, so the path is checked instead:
 * a sensitive name anywhere on it redacts the whole value.
 */
export function encodeRead(value: unknown, keyPath: readonly string[], options: EncodeOptions = {}): EncodeResult {
  if (options.redactor && keyPath.some((key) => options.redactor?.key(key))) {
    return { value: { $t: 'redacted' }, flags: { opaque: false, redacted: true, lossy: false } };
  }
  return encode(value, options);
}
