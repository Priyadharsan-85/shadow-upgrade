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
  jest?: { mock(name: string, factory: () => unknown): unknown; requireActual(name: string): unknown };
  afterAll?: (fn: () => void) => void;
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
    // By resolved path, not name: Jest resolves a name from the file that calls
    // jest.mock, which is outside the project when shadow-upgrade is a symlink
    // (pnpm, npm link). Mocks are keyed by path, so the app's require(name) matches.
    jest.mock(file, () => {
      const actual = jest.requireActual(file);
      const recorder = recorderFor(name, file);
      return recorder ? recorder.wrapModule(actual, name) : actual;
    });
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
