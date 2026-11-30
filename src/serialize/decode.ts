import type { Encoded, Tagged } from '../types';

/** Thrown when an encoded value cannot be turned back into a real value. */
export class DecodeError extends Error {
  override name = 'DecodeError';
}

export interface DecodeOptions {
  /** Resolves a `live` reference to the object produced by an earlier call. */
  live?: (id: number) => unknown;
  /** Builds the stand-in for a recorded callback argument. */
  callback?: (id: number) => unknown;
  /** Value used in place of redacted data. */
  redactedValue?: unknown;
}

const ERROR_TYPES: Record<string, ErrorConstructor> = {
  Error,
  TypeError,
  RangeError,
  SyntaxError,
  ReferenceError,
  EvalError,
  URIError,
};

const TYPED_ARRAYS: Record<string, new (buffer: ArrayBuffer) => ArrayBufferView> = {
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
  DataView,
};

class Decoder {
  private readonly ancestors: unknown[] = [];

  constructor(private readonly options: DecodeOptions) {}

  decode(value: Encoded): unknown {
    if (value === null || typeof value !== 'object') return value;
    return this.decodeTagged(value);
  }

  private decodeTagged(value: Tagged): unknown {
    switch (value.$t) {
      case 'undefined':
        return undefined;
      case 'number':
        return value.v === 'NaN' ? NaN : value.v === 'Infinity' ? Infinity : value.v === '-Infinity' ? -Infinity : -0;
      case 'bigint':
        return BigInt(value.v);
      case 'symbol':
        return Symbol(value.v);
      case 'date':
        return new Date(value.v ?? NaN);
      case 'regexp':
        return new RegExp(value.source, value.flags);
      case 'error': {
        const Ctor = ERROR_TYPES[value.name] ?? Error;
        const error = new Ctor(value.message);
        if (error.name !== value.name) error.name = value.name;
        if (value.code !== undefined) (error as { code?: unknown }).code = this.decode(value.code);
        return error;
      }
      case 'array': {
        const out: unknown[] = [];
        this.ancestors.push(out);
        try {
          for (const item of value.v) out.push(this.decode(item));
        } finally {
          this.ancestors.pop();
        }
        return out;
      }
      case 'object': {
        const out: Record<string, unknown> = {};
        this.ancestors.push(out);
        try {
          for (const [key, item] of Object.entries(value.v)) {
            // defineProperty keeps a literal "__proto__" key from changing the prototype.
            Object.defineProperty(out, key, { value: this.decode(item), enumerable: true, writable: true, configurable: true });
          }
        } finally {
          this.ancestors.pop();
        }
        return out;
      }
      case 'map': {
        const out = new Map<unknown, unknown>();
        this.ancestors.push(out);
        try {
          for (const [k, v] of value.v) out.set(this.decode(k), this.decode(v));
        } finally {
          this.ancestors.pop();
        }
        return out;
      }
      case 'set': {
        const out = new Set<unknown>();
        this.ancestors.push(out);
        try {
          for (const item of value.v) out.add(this.decode(item));
        } finally {
          this.ancestors.pop();
        }
        return out;
      }
      case 'bytes':
        return decodeBytes(value.cls, value.v);
      case 'cycle': {
        const target = this.ancestors[this.ancestors.length - value.up];
        if (target === undefined) throw new DecodeError(`Invalid cycle reference (${value.up} levels up)`);
        return target;
      }
      case 'live': {
        if (!this.options.live) throw new DecodeError(`No live object available for call #${value.id}`);
        return this.options.live(value.id);
      }
      case 'redacted':
        return this.options.redactedValue ?? '[REDACTED]';
      case 'accessor':
      case 'truncated':
        return undefined;
      case 'function':
        throw new DecodeError(`Cannot reconstruct function "${value.name || 'anonymous'}"`);
      case 'promise': {
        if (!value.settled) throw new DecodeError('Cannot reconstruct a promise');
        if (value.settled.kind === 'return') return Promise.resolve(this.decode(value.settled.value));
        const rejected = Promise.reject(this.decode(value.settled.error));
        // Handled here so a library that ignores it does not crash the process; awaiting it still throws.
        rejected.catch(() => undefined);
        return rejected;
      }
      case 'callback':
        if (!this.options.callback) throw new DecodeError(`No recorded answers for callback #${value.id}`);
        return this.options.callback(value.id);
      default: {
        const unknownTag: never = value;
        throw new DecodeError(`Unknown encoded tag: ${JSON.stringify(unknownTag)}`);
      }
    }
  }
}

function decodeBytes(cls: string, base64: string): unknown {
  const buffer = Buffer.from(base64, 'base64');
  if (cls === 'Buffer') return buffer;
  const copy = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
  if (cls === 'ArrayBuffer') return copy;
  const Ctor = TYPED_ARRAYS[cls];
  if (!Ctor) return new Uint8Array(copy);
  return new Ctor(copy);
}

/** Rebuilds a real JavaScript value from its encoded form. */
export function decode(value: Encoded, options: DecodeOptions = {}): unknown {
  return new Decoder(options).decode(value);
}
