import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decode, DecodeError, encode } from '../../src/serialize';

const roundtrip = (value: unknown, live?: (id: number) => unknown) => decode(encode(value).value, { live });

describe('decode', () => {
  it('round-trips primitives and special numbers', () => {
    for (const value of [null, true, false, 0, 1.5, 'text', undefined, 10n]) {
      assert.equal(roundtrip(value), value);
    }
    assert.ok(Number.isNaN(roundtrip(NaN)));
    assert.equal(roundtrip(Infinity), Infinity);
    assert.equal(roundtrip(-Infinity), -Infinity);
    assert.ok(Object.is(roundtrip(-0), -0));
  });

  it('round-trips built-in objects', () => {
    const date = roundtrip(new Date(1_700_000_000_000)) as Date;
    assert.ok(date instanceof Date);
    assert.equal(date.getTime(), 1_700_000_000_000);
    assert.ok(Number.isNaN((roundtrip(new Date('x')) as Date).getTime()));

    const re = roundtrip(/x+/gm) as RegExp;
    assert.equal(re.source, 'x+');
    assert.equal(re.flags, 'gm');

    assert.deepEqual(roundtrip(new Map([[1, { a: 2 }]])), new Map([[1, { a: 2 }]]));
    assert.deepEqual(roundtrip(new Set(['a', 'b'])), new Set(['a', 'b']));
  });

  it('round-trips binary data with the right type', () => {
    const buffer = roundtrip(Buffer.from('hello'));
    assert.ok(Buffer.isBuffer(buffer));
    assert.equal((buffer as Buffer).toString(), 'hello');

    const floats = roundtrip(new Float64Array([1.5, -2])) as Float64Array;
    assert.ok(floats instanceof Float64Array);
    assert.deepEqual(Array.from(floats), [1.5, -2]);

    const raw = roundtrip(new Uint8Array([1, 2, 3]).buffer) as ArrayBuffer;
    assert.ok(raw instanceof ArrayBuffer);
    assert.deepEqual(Array.from(new Uint8Array(raw)), [1, 2, 3]);
  });

  it('round-trips errors with their type and code', () => {
    const error = roundtrip(Object.assign(new RangeError('too big'), { code: 42 })) as RangeError & { code: number };
    assert.ok(error instanceof RangeError);
    assert.equal(error.message, 'too big');
    assert.equal(error.code, 42);

    class CustomError extends Error {
      override name = 'CustomError';
    }
    const custom = roundtrip(new CustomError('custom')) as Error;
    assert.equal(custom.name, 'CustomError');
    assert.equal(custom.message, 'custom');
  });

  it('rebuilds cycles', () => {
    const list: unknown[] = [1];
    list.push(list);
    const decoded = roundtrip(list) as unknown[];
    assert.equal(decoded[0], 1);
    assert.equal(decoded[1], decoded);

    const map = new Map<string, unknown>();
    map.set('me', map);
    const decodedMap = roundtrip(map) as Map<string, unknown>;
    assert.equal(decodedMap.get('me'), decodedMap);
  });

  it('does not let a "__proto__" key change the prototype', () => {
    // JSON.parse creates a real own "__proto__" key, exactly as reading a recording file does.
    const input = JSON.parse('{"$t":"object","v":{"__proto__":{"$t":"object","v":{"polluted":true}}}}');
    const decoded = decode(input) as Record<string, unknown>;
    assert.equal(Object.getPrototypeOf(decoded), Object.prototype);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.ok(Object.prototype.hasOwnProperty.call(decoded, '__proto__'));
  });

  it('resolves live references through the callback', () => {
    const handle = { id: 'live' };
    const decoded = decode({ $t: 'array', v: [{ $t: 'live', id: 3 }] }, { live: (id) => (id === 3 ? handle : undefined) }) as unknown[];
    assert.equal(decoded[0], handle);
  });

  it('refuses to invent functions, promises or missing live objects', () => {
    assert.throws(() => decode({ $t: 'function', name: 'cb' }), DecodeError);
    assert.throws(() => decode({ $t: 'promise' }), DecodeError);
    assert.throws(() => decode({ $t: 'live', id: 1 }), DecodeError);
    assert.throws(() => decode({ $t: 'callback', id: 0 }), DecodeError, 'no stand-in without a resolver');
  });

  it('encodes recorded callbacks as references and decodes them to stand-ins', () => {
    const byIndex = (a: number) => a;
    const compare = (a: number, b: number) => a - b;
    const other = () => 0;
    const callbacks = new Map<object, number>([[byIndex, 0], [compare, 1]]);
    const encoded = encode([byIndex, { nested: compare }, other], { callbackRef: (fn) => callbacks.get(fn) });
    assert.deepEqual(encoded.value, { $t: 'array', v: [{ $t: 'callback', id: 0 }, { $t: 'object', v: { nested: { $t: 'callback', id: 1 } } }, { $t: 'function', name: 'other' }] });
    assert.equal(encoded.flags.opaque, true, 'only the unknown function is opaque');

    const stand = () => 'stand-in';
    assert.equal(decode({ $t: 'callback', id: 1 }, { callback: (id) => (id === 1 ? stand : undefined) }), stand);
  });

  it('replaces redacted values with a placeholder', () => {
    assert.equal(decode({ $t: 'redacted' }), '[REDACTED]');
    assert.equal(decode({ $t: 'redacted' }, { redactedValue: 'x' }), 'x');
  });
});
