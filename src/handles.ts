/**
 * A "handle" is a library object whose behaviour matters more than its data:
 * class instances (a dayjs date, a Decimal, a parser) and functions returned
 * by a call (curried functions, factories). Handles are not compared by value.
 * Instead, the calls made on them are recorded and replayed.
 */

const VALUE_TAGS = new Set([
  '[object Date]',
  '[object RegExp]',
  '[object Map]',
  '[object Set]',
  '[object Error]',
  '[object Promise]',
  '[object WeakMap]',
  '[object WeakSet]',
  '[object ArrayBuffer]',
]);

export function isHandle(value: unknown): value is object {
  if (typeof value === 'function') return true;
  if (typeof value !== 'object' || value === null) return false;
  try {
    if (Array.isArray(value) || ArrayBuffer.isView(value) || value instanceof Error) return false;
    if (VALUE_TAGS.has(Object.prototype.toString.call(value))) return false;
    const proto: unknown = Object.getPrototypeOf(value);
    return proto !== null && proto !== Object.prototype;
  } catch {
    return false;
  }
}

/** A readable class name for a handle, e.g. `Dayjs` or `Function`. */
export function handleClass(value: object): string {
  try {
    if (typeof value === 'function') return 'Function';
    const proto = Object.getPrototypeOf(value) as { constructor?: { name?: unknown } } | null;
    const name = proto?.constructor?.name;
    return typeof name === 'string' && name !== '' ? name : 'Object';
  } catch {
    return 'Object';
  }
}

/** True for native promises only. Thenables such as query builders keep their own API. */
export function isNativePromise(value: unknown): value is Promise<unknown> {
  return value instanceof Promise && Object.getPrototypeOf(value) === Promise.prototype;
}
