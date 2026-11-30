import type { Encoded, Outcome, Tagged } from '../types';

export type Severity = 'breaking' | 'changed' | 'info';

export type DiffKind =
  /** The call returned before and throws now (or similar). */
  | 'outcome'
  /** A value has a different type. */
  | 'type'
  /** Same type, different value. */
  | 'changed'
  /** A key or item disappeared. */
  | 'removed'
  /** A key or item appeared. */
  | 'added'
  /** The new version called a callback with arguments the old one never used (`after`: those arguments). */
  | 'callback';

export interface DiffEntry {
  /** Where the difference is, e.g. `$.items[2].name`. */
  path: string;
  kind: DiffKind;
  severity: Severity;
  before?: Encoded;
  after?: Encoded;
}

export interface DiffOptions {
  /** Relative tolerance for floating point comparisons. */
  floatTolerance?: number;
  /** Stop after this many entries. */
  maxEntries?: number;
}

const SEVERITY_RANK: Record<Severity, number> = { breaking: 3, changed: 2, info: 1 };

export function maxSeverity(entries: readonly DiffEntry[]): Severity | undefined {
  let best: Severity | undefined;
  for (const entry of entries) {
    if (!best || SEVERITY_RANK[entry.severity] > SEVERITY_RANK[best]) best = entry.severity;
  }
  return best;
}

export function compareSeverity(a: Severity, b: Severity): number {
  return SEVERITY_RANK[a] - SEVERITY_RANK[b];
}

/** The logical type of an encoded value, used for messages and type checks. */
export function typeOf(value: Encoded | undefined): string {
  if (value === undefined) return 'missing';
  if (value === null) return 'null';
  if (typeof value !== 'object') return typeof value;
  switch (value.$t) {
    case 'number':
      return 'number';
    case 'object':
      return value.cls ? `object (${value.cls})` : 'object';
    default:
      return value.$t;
  }
}

function asNumber(value: Encoded): number | undefined {
  if (typeof value === 'number') return value;
  if (value !== null && typeof value === 'object' && value.$t === 'number') {
    return value.v === 'NaN' ? NaN : value.v === 'Infinity' ? Infinity : value.v === '-Infinity' ? -Infinity : -0;
  }
  return undefined;
}

function numbersEqual(a: number, b: number, tolerance: number): boolean {
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) && Number.isNaN(b);
  if (a === b) return true;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= tolerance * Math.max(Math.abs(a), Math.abs(b));
}

const keyPath = (base: string, key: string): string => (/^[A-Za-z_$][\w$]*$/.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`);

class Differ {
  readonly entries: DiffEntry[] = [];
  private readonly tolerance: number;
  private readonly maxEntries: number;

  constructor(options: DiffOptions) {
    this.tolerance = options.floatTolerance ?? 1e-9;
    this.maxEntries = options.maxEntries ?? 50;
  }

  private push(entry: DiffEntry): void {
    if (this.entries.length < this.maxEntries) this.entries.push(entry);
  }

  get full(): boolean {
    return this.entries.length >= this.maxEntries;
  }

  compare(a: Encoded, b: Encoded, path: string, severity: Severity): void {
    if (this.full) return;
    const na = asNumber(a);
    const nb = asNumber(b);
    if (na !== undefined && nb !== undefined) {
      if (!numbersEqual(na, nb, this.tolerance)) this.push({ path, kind: 'changed', severity, before: a, after: b });
      return;
    }
    const ta = typeOf(a);
    const tb = typeOf(b);
    if (ta !== tb) {
      // A different class of object with the same shape is worth showing, not alarming.
      if (ta.startsWith('object') && tb.startsWith('object')) {
        this.push({ path: `${path}<class>`, kind: 'changed', severity: 'info', before: ta, after: tb });
        this.compareTagged(a as Tagged, b as Tagged, path, severity);
        return;
      }
      this.push({ path, kind: 'type', severity: severity === 'info' ? 'info' : 'breaking', before: a, after: b });
      return;
    }
    if (a === null || typeof a !== 'object' || b === null || typeof b !== 'object') {
      if (a !== b) this.push({ path, kind: 'changed', severity, before: a, after: b });
      return;
    }
    this.compareTagged(a, b, path, severity);
  }

  private compareTagged(a: Tagged, b: Tagged, path: string, severity: Severity): void {
    switch (a.$t) {
      case 'array': {
        const other = (b as typeof a).v;
        const shared = Math.min(a.v.length, other.length);
        for (let i = 0; i < shared; i++) this.compare(a.v[i] as Encoded, other[i] as Encoded, `${path}[${i}]`, severity);
        for (let i = shared; i < a.v.length; i++) this.push({ path: `${path}[${i}]`, kind: 'removed', severity, before: a.v[i] as Encoded });
        for (let i = shared; i < other.length; i++) this.push({ path: `${path}[${i}]`, kind: 'added', severity, after: other[i] as Encoded });
        return;
      }
      case 'object': {
        const other = (b as typeof a).v;
        for (const [key, value] of Object.entries(a.v)) {
          const next = keyPath(path, key);
          if (!Object.prototype.hasOwnProperty.call(other, key)) {
            // Code reading a removed property gets undefined: treat it as breaking.
            this.push({ path: next, kind: 'removed', severity: severity === 'info' ? 'info' : 'breaking', before: value });
          } else {
            this.compare(value, other[key] as Encoded, next, severity);
          }
        }
        for (const [key, value] of Object.entries(other)) {
          if (!Object.prototype.hasOwnProperty.call(a.v, key)) this.push({ path: keyPath(path, key), kind: 'added', severity: 'info', after: value });
        }
        return;
      }
      case 'map': {
        const other = new Map((b as typeof a).v.map(([k, v]) => [JSON.stringify(k), v] as const));
        const seen = new Set<string>();
        for (const [k, v] of a.v) {
          const id = JSON.stringify(k);
          seen.add(id);
          const next = `${path}.get(${id})`;
          if (!other.has(id)) this.push({ path: next, kind: 'removed', severity, before: v });
          else this.compare(v, other.get(id) as Encoded, next, severity);
        }
        for (const [id, v] of other) {
          if (!seen.has(id)) this.push({ path: `${path}.get(${id})`, kind: 'added', severity, after: v });
        }
        return;
      }
      case 'set': {
        const left = a.v.map((item) => JSON.stringify(item));
        const right = (b as typeof a).v.map((item) => JSON.stringify(item));
        const rightCounts = new Map<string, number>();
        for (const item of right) rightCounts.set(item, (rightCounts.get(item) ?? 0) + 1);
        a.v.forEach((item, i) => {
          const id = left[i] as string;
          const count = rightCounts.get(id) ?? 0;
          if (count > 0) rightCounts.set(id, count - 1);
          else this.push({ path: `${path}.has(${id})`, kind: 'removed', severity, before: item });
        });
        (b as typeof a).v.forEach((item, i) => {
          const id = right[i] as string;
          const count = rightCounts.get(id) ?? 0;
          if (count > 0) {
            rightCounts.set(id, count - 1);
            this.push({ path: `${path}.has(${id})`, kind: 'added', severity, after: item });
          }
        });
        return;
      }
      case 'error': {
        const other = b as typeof a;
        if (a.name !== other.name) this.push({ path: `${path}.name`, kind: 'changed', severity, before: a.name, after: other.name });
        if (a.message !== other.message) this.push({ path: `${path}.message`, kind: 'changed', severity, before: a.message, after: other.message });
        if (a.code !== undefined || other.code !== undefined) {
          this.compare(a.code ?? { $t: 'undefined' }, other.code ?? { $t: 'undefined' }, `${path}.code`, severity);
        }
        return;
      }
      default: {
        if (JSON.stringify(a) !== JSON.stringify(b)) this.push({ path, kind: 'changed', severity, before: a, after: b });
      }
    }
  }
}

/** Compares two values structurally. */
export function diffValues(a: Encoded, b: Encoded, options: DiffOptions = {}, path = '$', severity: Severity = 'changed'): DiffEntry[] {
  const differ = new Differ(options);
  differ.compare(a, b, path, severity);
  return differ.entries;
}

const OUTCOME_WORDS: Record<Outcome['kind'], string> = {
  return: 'returned a value',
  throw: 'threw an error',
  handle: 'returned a library object',
  skipped: 'was not run',
};

export const describeOutcomeKind = (kind: Outcome['kind']): string => OUTCOME_WORDS[kind];

/** Compares what one call did on two versions. Skipped outcomes must be handled by the caller. */
export function diffOutcomes(a: Outcome, b: Outcome, options: DiffOptions = {}): DiffEntry[] {
  if (a.kind !== b.kind) {
    return [{ path: '$', kind: 'outcome', severity: 'breaking', before: a.kind, after: b.kind }];
  }
  switch (a.kind) {
    case 'return':
      return diffValues(a.value, (b as typeof a).value, options, '$', 'changed');
    case 'throw':
      return diffValues(a.error, (b as typeof a).error, options, '$error', 'changed');
    case 'handle': {
      const other = b as typeof a;
      const entries: DiffEntry[] = [];
      if (a.cls !== other.cls) entries.push({ path: '$<class>', kind: 'changed', severity: 'info', before: a.cls, after: other.cls });
      if (a.snapshot !== undefined && other.snapshot !== undefined) {
        // Internal state of a library object: informative only, behaviour is checked through later calls.
        entries.push(...diffValues(a.snapshot, other.snapshot, options, '$state', 'info'));
      }
      return entries;
    }
    case 'skipped':
      return [];
  }
}
