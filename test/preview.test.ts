import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { preview, previewArgs, previewOutcome } from '../src/preview';
import { encode } from '../src/serialize';

const show = (value: unknown, max?: number) => preview(encode(value).value, max);

describe('preview', () => {
  it('renders values like JavaScript', () => {
    assert.equal(show('05/12/2026'), '"05/12/2026"');
    assert.equal(show(42), '42');
    assert.equal(show(undefined), 'undefined');
    assert.equal(show(NaN), 'NaN');
    assert.equal(show(5n), '5n');
    assert.equal(show(new Date(Date.UTC(2026, 11, 5))), 'Date(2026-12-05T00:00:00.000Z)');
    assert.equal(show(/a/g), '/a/g');
    assert.equal(show(new RangeError('Invalid date')), 'RangeError: Invalid date');
    assert.equal(show({ year: 2026, 'a-b': [1, null] }), '{ year: 2026, "a-b": [1, null] }');
    assert.equal(show(new Map([['k', 1]])), 'Map { "k" => 1 }');
    assert.equal(show(Buffer.from('abc')), 'Buffer(3 bytes)');
  });

  it('truncates long output', () => {
    const text = show('x'.repeat(200), 20);
    assert.equal(text.length, 20);
    assert.ok(text.endsWith('…'));
  });

  it('renders argument lists and outcomes', () => {
    assert.equal(previewArgs([1, 'a']), '1, "a"');
    assert.equal(previewArgs([]), '');
    assert.equal(previewArgs([{ $t: 'live', id: 3 }]), '<object from call #3>');
    assert.equal(previewOutcome({ kind: 'throw', error: { $t: 'error', name: 'TypeError', message: 'x' } }), 'throws TypeError: x');
    assert.equal(previewOutcome({ kind: 'handle', cls: 'Dayjs' }), 'Dayjs object');
  });
});
