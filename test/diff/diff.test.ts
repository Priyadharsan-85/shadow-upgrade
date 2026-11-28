import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diffOutcomes, diffValues, maxSeverity, typeOf } from '../../src/diff/diff';
import { encode } from '../../src/serialize';

const diff = (a: unknown, b: unknown) => diffValues(encode(a).value, encode(b).value);

describe('diffValues', () => {
  it('finds nothing for equal values', () => {
    assert.deepEqual(diff({ a: [1, 'x', null], d: new Date(5), m: new Map([[1, 2]]) }, { a: [1, 'x', null], d: new Date(5), m: new Map([[1, 2]]) }), []);
  });

  it('ignores object key order', () => {
    assert.deepEqual(diff({ a: 1, b: 2 }, { b: 2, a: 1 }), []);
  });

  it('reports changed primitives with their path', () => {
    assert.deepEqual(diff({ when: '05/12/2026' }, { when: '12/05/2026' }), [
      { path: '$.when', kind: 'changed', severity: 'changed', before: '05/12/2026', after: '12/05/2026' },
    ]);
  });

  it('treats type changes and removed keys as breaking, added keys as info', () => {
    const entries = diff({ weekend: true, year: 2026 }, { year: '2026', quarter: 4 });
    assert.deepEqual(entries, [
      { path: '$.weekend', kind: 'removed', severity: 'breaking', before: true },
      { path: '$.year', kind: 'type', severity: 'breaking', before: 2026, after: '2026' },
      { path: '$.quarter', kind: 'added', severity: 'info', after: 4 },
    ]);
    assert.equal(maxSeverity(entries), 'breaking');
  });

  it('compares numbers with a floating point tolerance', () => {
    assert.deepEqual(diff(0.1 + 0.2, 0.3), []);
    assert.equal(diff(1, 1.001).length, 1);
    assert.deepEqual(diff(NaN, NaN), []);
    assert.equal(diff(Infinity, 1).length, 1);
  });

  it('reports array length changes', () => {
    assert.deepEqual(diff([1, 2], [1]), [{ path: '$[1]', kind: 'removed', severity: 'changed', before: 2 }]);
    assert.deepEqual(diff([1], [1, 3]), [{ path: '$[1]', kind: 'added', severity: 'changed', after: 3 }]);
  });

  it('compares sets as multisets and maps by key', () => {
    assert.deepEqual(diff(new Set([1, 2]), new Set([2, 1])), []);
    assert.deepEqual(diff(new Set([1, 2]), new Set([2, 3])), [
      { path: '$.has(1)', kind: 'removed', severity: 'changed', before: 1 },
      { path: '$.has(3)', kind: 'added', severity: 'changed', after: 3 },
    ]);
    assert.deepEqual(diff(new Map([['a', 1]]), new Map([['a', 2]])), [{ path: '$.get("a")', kind: 'changed', severity: 'changed', before: 1, after: 2 }]);
  });

  it('quotes keys that are not identifiers', () => {
    assert.equal(diff({ 'content-type': 'a' }, { 'content-type': 'b' })[0]?.path, '$["content-type"]');
  });

  it('caps the number of entries', () => {
    const a = Array.from({ length: 100 }, (_, i) => i);
    const b = a.map((n) => n + 1);
    assert.equal(diffValues(encode(a).value, encode(b).value, { maxEntries: 10 }).length, 10);
  });

  it('names logical types', () => {
    assert.equal(typeOf(encode(undefined).value), 'undefined');
    assert.equal(typeOf(encode(new Date()).value), 'date');
    assert.equal(typeOf(encode(NaN).value), 'number');
    assert.equal(typeOf(undefined), 'missing');
  });
});

describe('diffOutcomes', () => {
  it('flags a call that now throws as breaking', () => {
    const entries = diffOutcomes({ kind: 'return', value: 1 }, { kind: 'throw', error: { $t: 'error', name: 'RangeError', message: 'x' } });
    assert.deepEqual(entries, [{ path: '$', kind: 'outcome', severity: 'breaking', before: 'return', after: 'throw' }]);
  });

  it('compares error names and messages', () => {
    const entries = diffOutcomes(
      { kind: 'throw', error: { $t: 'error', name: 'TypeError', message: 'bad' } },
      { kind: 'throw', error: { $t: 'error', name: 'RangeError', message: 'bad' } },
    );
    assert.deepEqual(entries, [{ path: '$error.name', kind: 'changed', severity: 'changed', before: 'TypeError', after: 'RangeError' }]);
  });

  it('reports library object state changes as info only', () => {
    const entries = diffOutcomes(
      { kind: 'handle', cls: 'Dayjs', snapshot: { $t: 'object', cls: 'Dayjs', v: { $L: 'en' } } },
      { kind: 'handle', cls: 'Dayjs', snapshot: { $t: 'object', cls: 'Dayjs', v: { $L: 'en', $x: { $t: 'object', v: {} } } } },
    );
    assert.equal(maxSeverity(entries), 'info');
  });
});
