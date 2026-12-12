/**
 * A Jest setup file. Add it to the Jest config:
 *
 *   "setupFilesAfterEnv": ["shadow-upgrade/jest"]
 *
 * Jest loads modules with its own module registry instead of Node's loader, so
 * the recorder that `shadow-upgrade record` preloads never sees them. In every
 * test file, this replaces each recorded package in Jest's registry with its
 * recording proxy, and writes the recording when the file's tests are done.
 *
 * It does nothing unless `shadow-upgrade record` runs Jest (which sets
 * SHADOW_PACKAGES), so it can stay in the config.
 */
import { createRedactor } from './redact';
import { loadConfig } from './recorder/config';
import { createRecorders } from './recorder/session';
import { newSessionId, RecordingStore } from './recorder/store';

/** The parts of Jest's globals this file uses. */
interface JestGlobals {
  jest?: {
    mock(name: string, factory: () => unknown): unknown;
    requireActual(name: string): unknown;
    /** Jest 27+: replaces a module for `import` when Jest runs ES modules (--experimental-vm-modules). */
    unstable_mockModule?(name: string, factory: () => unknown): unknown;
  };
  afterAll?: (fn: () => void) => void;
}

/**
 * The module namespace `import` sees for a package: the default export and
 * one named export per property. Functions and objects come from the
 * recording proxy, so calls through them are recorded; plain values come from
 * the package itself, because building the namespace is not a read the app
 * made (and named constants bound at import are not recorded anyway). A
 * package compiled from ES modules (`__esModule`) already has its default
 * export as a property.
 */
export function esmNamespace(wrapped: unknown, actual: unknown): Record<string, unknown> {
  const namespace: Record<string, unknown> = {};
  const proxied = wrapped as Record<string, unknown>;
  if (actual !== null && (typeof actual === 'object' || typeof actual === 'function')) {
    const source = actual as Record<string, unknown>;
    for (const key of Object.keys(source)) {
      if (key === '__esModule') continue;
      const value = source[key];
      namespace[key] = value !== null && (typeof value === 'object' || typeof value === 'function') ? proxied[key] : value;
    }
  }
  const compiled = (actual as { __esModule?: unknown } | null)?.__esModule === true;
  if (!compiled) namespace.default = wrapped;
  return namespace;
}

export interface JestSetupResult {
  /** The packages replaced in Jest's registry. */
  mocked: string[];
}

/**
 * Replaces the recorded packages in Jest's module registry. Exported for tests;
 * Jest runs it when it loads this file.
 */
export function setupJest(globals: JestGlobals, env: NodeJS.ProcessEnv = process.env, resolve: (name: string) => string = (name) => require.resolve(name, { paths: [process.cwd()] })): JestSetupResult {
  const config = loadConfig(env);
  const { jest, afterAll } = globals;
  if (config.packages.length === 0 || !jest) return { mocked: [] };

  const session = newSessionId();
  const store = new RecordingStore(config.dir, session);
  const log = (message: string) => {
    if (config.debug) process.stderr.write(`[shadow-upgrade] ${message}\n`);
  };
  const recorderFor = createRecorders({ config, session, store, redactor: config.redact ? createRedactor({ extraKeys: config.redactKeys }) : undefined, log });
  const mocked: string[] = [];
  for (const name of config.packages) {
    let file: string;
    try {
      file = resolve(name);
    } catch {
      log(`${name} is not installed here; not recording it under Jest`);
      continue;
    }
    // One proxy per test file, shared by require() and import.
    let loaded: { actual: unknown; wrapped: unknown } | undefined;
    const load = () => {
      if (!loaded) {
        const actual = jest.requireActual(file);
        const recorder = recorderFor(name, file);
        loaded = { actual, wrapped: recorder ? recorder.wrapModule(actual, name) : actual };
      }
      return loaded;
    };
    // By resolved path, not name: Jest resolves a name from the file that calls
    // jest.mock, which is outside the project when shadow-upgrade is a symlink
    // (pnpm, npm link). Mocks are keyed by path, so the app's require(name) matches.
    jest.mock(file, () => load().wrapped);
    // By name for import: Jest resolves it with ES module conditions, which can
    // pick another file than require() does in a package with both builds. Jest
    // resolves it right away, from this file: when that fails (shadow-upgrade
    // is a symlink), use the file the project resolves.
    const esmFactory = () => {
      const { actual, wrapped } = load();
      return esmNamespace(wrapped, actual);
    };
    try {
      jest.unstable_mockModule?.(name, esmFactory);
    } catch {
      jest.unstable_mockModule?.(file, esmFactory);
    }
    mocked.push(name);
  }
  // Each test file runs in its own module registry: write what it recorded when it is done.
  afterAll?.(() => store.flush());
  if (mocked.length > 0) log(`recording ${mocked.join(', ')} under Jest`);
  return { mocked };
}

declare const jest: JestGlobals['jest'];
declare const afterAll: JestGlobals['afterAll'];

setupJest({
  jest: typeof jest === 'undefined' ? undefined : jest,
  afterAll: typeof afterAll === 'undefined' ? undefined : afterAll,
});
