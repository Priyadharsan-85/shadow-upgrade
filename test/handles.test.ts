import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { handleClass, isHandle, isNativePromise } from '../src/handles';

describe('handles', () => {
  class Money {
    constructor(readonly cents: number) {}
    format() {
      return (this.cents / 100).toFixed(2);
    }
  }

  it('treats class instances and functions as handles', () => {
    assert.equal(isHandle(new Money(100)), true);
    assert.equal(isHandle(() => 1), true);
    assert.equal(isHandle(new URL('https://example.com')), true);
  });

  it('treats data as values', () => {
    for (const value of [1, 'a', null, undefined, {}, [], Object.create(null), new Date(), /x/, new Map(), new Set(), new Error('x'), Buffer.from('x'), new Uint8Array(1), Promise.resolve()]) {
      assert.equal(isHandle(value), false, Object.prototype.toString.call(value));
    }
  });

  it('names handle classes', () => {
    assert.equal(handleClass(new Money(1)), 'Money');
    assert.equal(handleClass(() => 1), 'Function');
    assert.equal(handleClass(Object.create({})), 'Object');
  });

  it('only recognises native promises', () => {
    class Subclass extends Promise<number> {}
    assert.equal(isNativePromise(Promise.resolve(1)), true);
    assert.equal(isNativePromise(Subclass.resolve(1)), false);
    assert.equal(isNativePromise({ then() {} }), false);
  });
});
