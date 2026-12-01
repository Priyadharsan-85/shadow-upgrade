import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DiffEntry } from '../../src/diff/diff';
import { inputValues, isNoise, partitionNoise } from '../../src/diff/noise';

const now = Date.UTC(2026, 10, 28, 12);
const changed = (before: DiffEntry['before'], after: DiffEntry['after']): DiffEntry => ({ path: '$', kind: 'changed', severity: 'changed', before, after });

describe('noise', () => {
  it('ignores current timestamps in milliseconds, seconds, ISO strings and dates', () => {
    assert.equal(isNoise(changed(now, now + 5), { now }), true);
    assert.equal(isNoise(changed(Math.floor(now / 1000), Math.floor(now / 1000) + 1), { now }), true);
    assert.equal(isNoise(changed(new Date(now).toISOString(), new Date(now + 1000).toISOString()), { now }), true);
    assert.equal(isNoise(changed({ $t: 'date', v: now }, { $t: 'date', v: now + 1 }), { now }), true);
  });

  it('keeps changes to fixed dates and ordinary numbers', () => {
    const fixed = Date.UTC(2020, 0, 1);
    assert.equal(isNoise(changed(fixed, fixed + 1), { now }), false);
    assert.equal(isNoise(changed(3, 4), { now }), false);
    assert.equal(isNoise(changed('05/12/2026', '12/05/2026'), { now }), false);
    // Seconds turned into milliseconds is a real change even near "now".
    assert.equal(isNoise(changed(Math.floor(now / 1000), now), { now }), false);
  });

  it('ignores random UUIDs', () => {
    assert.equal(isNoise(changed('3b241101-e2bb-4255-8caf-4136c566a962', '9f1c2a4e-0d7b-4f6e-a1b2-c3d4e5f60718')), true);
    assert.equal(isNoise(changed('not-a-uuid', '9f1c2a4e-0d7b-4f6e-a1b2-c3d4e5f60718')), false);
  });

  it('never treats structural changes as noise', () => {
    assert.equal(isNoise({ path: '$.x', kind: 'removed', severity: 'breaking', before: now }, { now }), false);
  });

  it('keeps changes to timestamps and ids the app passed in', () => {
    const id = '3b241101-e2bb-4255-8caf-4136c566a962';
    const inputs = inputValues([{ $t: 'array', v: [now, now + 1] }, { $t: 'object', v: { id, at: { $t: 'date', v: now + 2 } } }]);
    assert.equal(isNoise(changed(now, now + 9), { now, inputs }), false);
    assert.equal(isNoise(changed(now + 9, { $t: 'date', v: now + 2 }), { now, inputs }), false, 'a date argument matches its number');
    assert.equal(isNoise(changed(id, '9f1c2a4e-0d7b-4f6e-a1b2-c3d4e5f60718'), { inputs }), false);
    assert.equal(isNoise(changed(now + 5, now + 6), { now, inputs }), true, 'a fresh timestamp is still noise');
  });

  it('keeps reordered timestamps', () => {
    const swapped = partitionNoise([{ ...changed(now, now + 1), path: '$[0]' }, { ...changed(now + 1, now), path: '$[1]' }], { now });
    assert.equal(swapped.real.length, 2);
    assert.equal(swapped.noise.length, 0);
  });

  it('partitions entries', () => {
    const { real, noise } = partitionNoise([changed(now, now + 1), changed('a', 'b')], { now });
    assert.equal(real.length, 1);
    assert.equal(noise.length, 1);
  });
});
