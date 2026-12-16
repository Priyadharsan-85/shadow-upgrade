/** The recording format version this build reads and writes (`v` in every record). */
export const RECORDING_FORMAT = 1;

/**
 * A JSON-safe representation of any JavaScript value.
 *
 * JSON primitives are stored as-is. Everything else is stored as a tagged
 * object (`$t`) so it can be compared structurally and, where possible,
 * reconstructed for replay.
 */
export type Encoded = null | boolean | number | string | Tagged;

export type Tagged =
  | { $t: 'undefined' }
  | { $t: 'number'; v: 'NaN' | 'Infinity' | '-Infinity' | '-0' }
  | { $t: 'bigint'; v: string }
  | { $t: 'symbol'; v: string }
  | { $t: 'date'; v: number | null }
  | { $t: 'regexp'; source: string; flags: string }
  | { $t: 'error'; name: string; message: string; code?: Encoded }
  | { $t: 'array'; v: Encoded[] }
  | { $t: 'object'; v: { [key: string]: Encoded }; cls?: string }
  | { $t: 'map'; v: Array<[Encoded, Encoded]> }
  | { $t: 'set'; v: Encoded[] }
  | { $t: 'bytes'; cls: string; v: string }
  | { $t: 'function'; name: string }
  | { $t: 'cycle'; up: number }
  | { $t: 'accessor' }
  | { $t: 'truncated' }
  | { $t: 'redacted' }
  /** A promise; `settled` is how it settled while the call ran, when the recorder saw that. */
  | { $t: 'promise'; settled?: Extract<Outcome, { kind: 'return' } | { kind: 'throw' }> }
  /** A reference to a library object returned by an earlier recorded call. */
  | { $t: 'live'; id: number }
  /** A function the app passed as an argument: entry `id` of the record's `callbacks`. */
  | { $t: 'callback'; id: number };

export type TagName = Tagged['$t'];

/** What a call did. */
export type Outcome =
  | { kind: 'return'; value: Encoded }
  | { kind: 'throw'; error: Encoded }
  /**
   * The call returned a library object (class instance or function) whose
   * behaviour is observed through later calls on it. `snapshot` captures its
   * own enumerable state for informational comparison.
   */
  | { kind: 'handle'; cls: string; snapshot?: Encoded }
  | {
      kind: 'skipped';
      reason: string;
      /**
       * Set when the version under test asked a callback something that was
       * never recorded: which callback, and the arguments it was called with.
       */
      asked?: {
        callback: number;
        args: Encoded[];
        /** The recorded arguments closest to `args`, to show what differs. */
        closest?: Encoded[];
      };
    };

/** One time the library called a callback, while the recorded call was running. */
export interface CallbackInvocation {
  /** The arguments the library passed, encoded with snapshot limits. */
  args: Encoded[];
  /**
   * What the callback returned to the library, or threw. With `async`, what
   * the promise it returned resolved to, or rejected with.
   */
  outcome: Extract<Outcome, { kind: 'return' } | { kind: 'throw' }>;
  /** The callback returned a promise; `outcome` is how it settled. */
  async?: true;
}

/** Everything one callback argument did during a call, in order. */
export interface CallbackLog {
  calls: CallbackInvocation[];
}

/**
 * The answers a callback registered by an earlier call gave while a later call
 * ran: `marked.use({ renderer })` stores the renderer, and `marked.parse()` calls
 * it. `record` and `callback` name where it was registered: that call's id
 * (same session) and the callback's index in its `callbacks`.
 */
export interface LaterCallbackLog extends CallbackLog {
  record: number;
  callback: number;
}

/** Which function was called. */
export type Target =
  /** A function reached from the module's exports, e.g. `require('pkg').a.b()`. */
  | { kind: 'export'; module: string; path: string[] }
  /** A function reached from a library object returned by an earlier call. */
  | { kind: 'result'; parent: number; path: string[] };

export interface CallRecord {
  /** Recording format version. */
  v: typeof RECORDING_FORMAT;
  /** Call id, unique and increasing within a session. */
  id: number;
  /** Recording session (one per recorded process). */
  session: string;
  /** Package name, e.g. `dayjs` or `@scope/name`. */
  pkg: string;
  /** Installed version of the package when the call was recorded. */
  version: string;
  target: Target;
  /**
   * True when the app read a value (`lib.VERSION`, `lib.defaults.format`)
   * instead of calling a function. `args` is empty and `construct` is false;
   * the outcome is the value that was read. Absent for calls.
   */
  read?: true;
  construct: boolean;
  /** True when the call returned a native Promise that was awaited by the recorder. */
  async: boolean;
  args: Encoded[];
  /**
   * For each `{ $t: 'callback' }` argument, what the library called it with and
   * what it returned. Replay answers the same questions with the same answers.
   */
  callbacks?: CallbackLog[];
  /** Answers of callbacks registered by earlier calls, given while this call ran. */
  laterCallbacks?: LaterCallbackLog[];
  outcome: Outcome;
  /** False when the arguments cannot be reconstructed (callbacks, promises...). */
  replayable: boolean;
  /** Why the call is not replayable. */
  reason?: string;
  /**
   * True when the arguments were reproduced exactly. Redacted or truncated
   * arguments are still replayed, but the recorded outcome is not used as a
   * reference.
   */
  exact: boolean;
  /** `relative/file.js:line` of the application code that made the call. */
  callsite?: string;
  /** Epoch milliseconds. */
  time: number;
}

/** Written once per recording session next to its records. */
export interface SessionMeta {
  v: typeof RECORDING_FORMAT;
  session: string;
  pkg: string;
  version: string;
  node: string;
  platform: string;
  timeZone: string;
  locale: string;
  startedAt: number;
  /** Redaction settings used while recording; replay applies the same ones to results. */
  redaction?: { enabled: boolean; extraKeys: string[] };
  /** Share of top-level calls that was recorded, when less than all of them. */
  sample?: number;
}
