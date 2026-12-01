import type { Encoded } from '../types';
import type { DiffEntry } from './diff';

/**
 * Differences that come from *when* or *where* a call ran rather than from
 * the library version: current timestamps and random identifiers.
 *
 * Most noise is already caught by replaying the old version twice (see
 * analyze.ts); these rules catch values that happened to match in both
 * baseline runs but not in the candidate run.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

export interface NoiseOptions {
  /** Reference "now" in epoch milliseconds. */
  now?: number;
  /** How far from now a value may be and still count as "the current time". */
  windowMs?: number;
  /**
   * Values the app passed to the call (see `inputValues`). A timestamp that
   * came in as an argument is data, not the clock, however close to now it is.
   */
  inputs?: ReadonlySet<string>;
}

/** A comparable key for a primitive or a date, or undefined for anything else. */
function valueKey(value: Encoded | undefined): string | undefined {
  if (typeof value === 'number' || typeof value === 'string') return `${typeof value}:${value}`;
  if (value !== null && typeof value === 'object' && value.$t === 'date' && value.v !== null) return `number:${value.v}`;
  return undefined;
}

/** Keys of the numbers, strings and dates inside encoded values, e.g. a call's arguments. */
export function inputValues(values: readonly Encoded[], limit = 10_000): Set<string> {
  const keys = new Set<string>();
  const stack: unknown[] = [...values];
  while (stack.length > 0 && keys.size < limit) {
    const value = stack.pop();
    const key = valueKey(value as Encoded);
    if (key !== undefined) keys.add(key);
    else if (Array.isArray(value)) stack.push(...value);
    else if (value !== null && typeof value === 'object') stack.push(...Object.values(value));
  }
  return keys;
}

const DAY = 86_400_000;

function nearNow(ms: number, now: number, windowMs: number): boolean {
  return Math.abs(ms - now) <= windowMs;
}

type TimeForm = 'ms' | 'seconds' | 'iso' | 'date';

/** How a value represents "the current time", if it does. */
function timeForm(value: Encoded | undefined, now: number, windowMs: number): TimeForm | undefined {
  if (typeof value === 'number') {
    if (nearNow(value, now, windowMs)) return 'ms';
    if (nearNow(value * 1000, now, windowMs)) return 'seconds';
    return undefined;
  }
  if (typeof value === 'string' && ISO_TIMESTAMP.test(value)) {
    const ms = Date.parse(value);
    return !Number.isNaN(ms) && nearNow(ms, now, windowMs) ? 'iso' : undefined;
  }
  if (value !== null && typeof value === 'object' && value.$t === 'date' && value.v !== null) {
    return nearNow(value.v, now, windowMs) ? 'date' : undefined;
  }
  return undefined;
}

export function isNoise(entry: DiffEntry, options: NoiseOptions = {}): boolean {
  if (entry.kind !== 'changed') return false;
  const now = options.now ?? Date.now();
  const windowMs = options.windowMs ?? DAY;
  const { before, after } = entry;
  // Values the app passed in are data, not the current time or a fresh random id.
  const inputs = options.inputs;
  if (inputs && [before, after].some((value) => inputs.has(valueKey(value as Encoded) ?? ''))) return false;
  if (typeof before === 'string' && typeof after === 'string' && UUID.test(before) && UUID.test(after)) return true;
  const form = timeForm(before, now, windowMs);
  // Same representation, slightly different moment: noise. A change of unit (seconds -> ms) is real.
  return form !== undefined && form === timeForm(after, now, windowMs);
}

/**
 * Splits entries into real differences and noise. When a new value equals an
 * old value found elsewhere in the result, values were reordered or swapped:
 * that is a real change, not a clock that moved.
 */
export function partitionNoise(entries: readonly DiffEntry[], options: NoiseOptions = {}): { real: DiffEntry[]; noise: DiffEntry[] } {
  const olds = new Set(entries.map((entry) => valueKey(entry.before as Encoded)).filter((key): key is string => key !== undefined));
  const real: DiffEntry[] = [];
  const noise: DiffEntry[] = [];
  for (const entry of entries) {
    const moved = entry.kind === 'changed' && olds.has(valueKey(entry.after as Encoded) ?? '');
    (!moved && isNoise(entry, options) ? noise : real).push(entry);
  }
  return { real, noise };
}
