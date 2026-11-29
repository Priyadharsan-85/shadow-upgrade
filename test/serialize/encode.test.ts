import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRedactor } from '../../src/redact';
import { encode, encodeAll, encodeRead } from '../../src/serialize';

describe('encode', () => {
  it('keeps JSON primitives as-is', () => {
    assert.equal(encode(null).value, null);
    assert.equal(encode(true).value, true);
    assert.equal(encode(42.5).value, 42.5);
    assert.equal(encode('hello').value, 'hello');
  });

  it('tags values JSON cannot represent', () => {
    assert.deepEqual(encode(undefined).value, { $t: 'undefined' });
    assert.deepEqual(encode(NaN).value, { $t: 'number', v: 'NaN' });
    assert.deepEqual(encode(Infinity).value, { $t: 'number', v: 'Infinity' });
    assert.deepEqual(encode(-Infinity).value, { $t: 'number', v: '-Infinity' });
    assert.deepEqual(encode(-0).value, { $t: 'number', v: '-0' });
    assert.deepEqual(encode(10n).value, { $t: 'bigint', v: '10' });
    assert.deepEqual(encode(Symbol('s')).value, { $t: 'symbol', v: 's' });
  });

  it('encodes built-in objects', () => {
    assert.deepEqual(encode(new Date(0)).value, { $t: 'date', v: 0 });
    assert.deepEqual(encode(new Date('invalid')).value, { $t: 'date', v: null });
    assert.deepEqual(encode(/a+b/gi).value, { $t: 'regexp', source: 'a+b', flags: 'gi' });
    assert.deepEqual(encode(new Map([['a', 1]])).value, { $t: 'map', v: [['a', 1]] });
    assert.deepEqual(encode(new Set([1, 2])).value, { $t: 'set', v: [1, 2] });
    assert.deepEqual(encode(Buffer.from('hi')).value, { $t: 'bytes', cls: 'Buffer', v: 'aGk=' });
    assert.deepEqual(encode(new Uint16Array([1])).value, { $t: 'bytes', cls: 'Uint16Array', v: 'AQA=' });
  });

  it('encodes errors by name, message and code', () => {
    const error = Object.assign(new TypeError('bad input'), { code: 'E_BAD' });
    assert.deepEqual(encode(error).value, { $t: 'error', name: 'TypeError', message: 'bad input', code: 'E_BAD' });
  });

  it('encodes arrays and plain objects recursively', () => {
    assert.deepEqual(encode({ a: [1, { b: undefined }] }).value, {
      $t: 'object',
      v: { a: { $t: 'array', v: [1, { $t: 'object', v: { b: { $t: 'undefined' } } }] } },
    });
  });

  it('records the class of non-plain objects and marks them lossy', () => {
    class Point {
      constructor(
        public x: number,
        public y: number,
      ) {}
    }
    const result = encode(new Point(1, 2));
    assert.deepEqual(result.value, { $t: 'object', cls: 'Point', v: { x: 1, y: 2 } });
    assert.equal(result.flags.lossy, true);
  });

  it('detects cycles instead of recursing forever', () => {
    const node: Record<string, unknown> = { name: 'root' };
    node.self = node;
    assert.deepEqual(encode(node).value, { $t: 'object', v: { name: 'root', self: { $t: 'cycle', up: 1 } } });
  });

  it('encodes shared (non-cyclic) references twice', () => {
    const shared = { n: 1 };
    assert.deepEqual(encode([shared, shared]).value, {
      $t: 'array',
      v: [
        { $t: 'object', v: { n: 1 } },
        { $t: 'object', v: { n: 1 } },
      ],
    });
  });

  it('never runs getters', () => {
    let calls = 0;
    const value = {
      get expensive() {
        calls++;
        return 1;
      },
    };
    const result = encode(value);
    assert.equal(calls, 0);
    assert.deepEqual(result.value, { $t: 'object', v: { expensive: { $t: 'accessor' } } });
    assert.equal(result.flags.lossy, true);
  });

  it('flags functions and promises as opaque', () => {
    assert.equal(encode(function named() {}).flags.opaque, true);
    assert.equal(encode(Promise.resolve(1)).flags.opaque, true);
    assert.deepEqual(encode({ cb: () => 1 }).value, { $t: 'object', v: { cb: { $t: 'function', name: 'cb' } } });
  });

  it('truncates deep, long and large values and marks them lossy', () => {
    const deep = encode({ a: { b: { c: 1 } } }, { maxDepth: 2 });
    assert.deepEqual(deep.value, { $t: 'object', v: { a: { $t: 'object', v: { b: { $t: 'truncated' } } } } });
    assert.equal(deep.flags.lossy, true);

    const long = encode('abcdef', { maxString: 3 });
    assert.equal(long.value, 'abc');
    assert.equal(long.flags.lossy, true);

    const big = encode([1, 2, 3, 4], { maxItems: 2 });
    assert.deepEqual(big.value, { $t: 'array', v: [1, 2] });
    assert.equal(big.flags.lossy, true);
  });

  it('replaces known live objects with references', () => {
    const handle = { internal: true };
    const result = encode({ when: handle }, { liveRef: (v) => (v === handle ? 7 : undefined) });
    assert.deepEqual(result.value, { $t: 'object', v: { when: { $t: 'live', id: 7 } } });
    assert.equal(result.flags.opaque, false);
  });

  it('does not throw on hostile objects', () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    const result = encode(proxy);
    assert.deepEqual(result.value, { $t: 'truncated' });
    assert.equal(result.flags.lossy, true);
  });

  it('shares flags across all arguments in encodeAll', () => {
    const result = encodeAll(['a', () => 1]);
    assert.deepEqual(result.values, ['a', { $t: 'function', name: '' }]);
    assert.equal(result.flags.opaque, true);
  });
});

describe('encodeRead', () => {
  const redactor = createRedactor();

  it('redacts a value read through a sensitive name anywhere on the path', () => {
    for (const keyPath of [['password'], ['settings', 'password'], ['apiKey', 'value']]) {
      const result = encodeRead('hunter2', keyPath, { redactor });
      assert.deepEqual(result.value, { $t: 'redacted' }, keyPath.join('.'));
      assert.equal(result.flags.redacted, true);
    }
  });

  it('encodes other reads like any value', () => {
    assert.deepEqual(encodeRead('DD/MM/YYYY', ['defaults', 'format'], { redactor }).value, 'DD/MM/YYYY');
    assert.deepEqual(encodeRead('hunter2', ['settings', 'password']).value, 'hunter2', 'no redactor, no redaction');
  });
});
