import { findPackageRoot, readPackageJson } from '../pkg';
import type { Redactor } from '../serialize';
import { RECORDING_FORMAT, type SessionMeta } from '../types';
import type { RecorderConfig } from './config';
import type { RecordingStore } from './store';
import { Recorder } from './wrap';

export interface RecordersOptions {
  config: RecorderConfig;
  session: string;
  store: RecordingStore;
  redactor: Redactor | undefined;
  log: (message: string) => void;
  /** Where the recorders are kept, by `name@version` (default: a new map). */
  recorders?: Map<string, Recorder>;
}

/**
 * One recorder per package version in a recording session, created when the
 * package is first loaded, with the session's metadata written next to it.
 * Shared by the preload (`register.ts`) and the Jest setup file (`jest.ts`).
 */
export function createRecorders(options: RecordersOptions): (name: string, resolvedFile: string) => Recorder | undefined {
  const { config, session, store, redactor, log } = options;
  const recorders = options.recorders ?? new Map<string, Recorder>();
  return (name, resolvedFile) => {
    const root = findPackageRoot(resolvedFile, name);
    const version = root ? readPackageJson(root)?.version : undefined;
    if (!version) {
      log(`could not determine the version of ${name}; not recording it`);
      return undefined;
    }
    const key = `${name}@${version}`;
    let recorder = recorders.get(key);
    if (!recorder) {
      recorder = new Recorder({ pkg: name, version, session, sink: (record) => store.add(record), redactor, maxCalls: config.maxCalls, sample: config.sample });
      recorders.set(key, recorder);
      const resolved = Intl.DateTimeFormat().resolvedOptions();
      const meta: SessionMeta = {
        v: RECORDING_FORMAT,
        session,
        pkg: name,
        version,
        node: process.version,
        platform: process.platform,
        timeZone: process.env.TZ || resolved.timeZone,
        locale: resolved.locale,
        startedAt: Date.now(),
        redaction: { enabled: config.redact, extraKeys: config.redactKeys },
        ...(config.sample < 1 ? { sample: config.sample } : {}),
      };
      store.writeMeta(meta);
      log(`recording ${key}`);
    }
    return recorder;
  };
}
