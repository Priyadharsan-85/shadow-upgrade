/**
 * Preload script: `node --require shadow-upgrade/register app.js`
 * (the `shadow-upgrade record` command sets this up for you).
 *
 * Hooks `require` so the packages listed in SHADOW_PACKAGES are wrapped by a
 * Recorder the first time application code loads them.
 */
import Module from 'node:module';
import path from 'node:path';
import { findPackageRoot, packageNameOf, readPackageJson } from '../pkg';
import { createRedactor } from '../redact';
import type { SessionMeta } from '../types';
import { loadConfig, type RecorderConfig } from './config';
import { newSessionId, RecordingStore } from './store';
import { Recorder } from './wrap';

type LoadFunction = (request: string, parent: NodeModule | undefined, isMain: boolean) => unknown;
type ResolveFunction = (request: string, parent: NodeModule | undefined, isMain: boolean) => string;

interface ModuleInternals {
  _load: LoadFunction;
  _resolveFilename: ResolveFunction;
}

const INSTALLED = Symbol.for('shadow-upgrade.register');
const OWN_DIST = path.resolve(__dirname, '..') + path.sep;

export interface Installation {
  config: RecorderConfig;
  store: RecordingStore;
  recorders: Map<string, Recorder>;
}

function isApplicationCode(parent: NodeModule | undefined, config: RecorderConfig): boolean {
  const file = parent?.filename;
  if (!file) return true;
  if (file.startsWith(OWN_DIST)) return false;
  return config.includeDependencies || !/[\\/]node_modules[\\/]/.test(file);
}

export function install(config: RecorderConfig = loadConfig()): Installation | undefined {
  const globalState = globalThis as { [INSTALLED]?: Installation };
  if (globalState[INSTALLED]) return globalState[INSTALLED];
  if (config.packages.length === 0) return undefined;

  const internals = Module as unknown as ModuleInternals;
  const tracked = new Set(config.packages);
  const session = newSessionId();
  const store = new RecordingStore(config.dir, session);
  store.attachToProcess();
  const redactor = config.redact ? createRedactor({ extraKeys: config.redactKeys }) : undefined;
  const recorders = new Map<string, Recorder>();
  const wrapped = new WeakMap<object, Map<string, unknown>>();
  const originalLoad = internals._load;

  const log = (message: string) => {
    if (config.debug) process.stderr.write(`[shadow-upgrade] ${message}\n`);
  };

  const recorderFor = (name: string, resolvedFile: string): Recorder | undefined => {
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
        v: 1,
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

  internals._load = function shadowLoad(this: unknown, request: string, parent: NodeModule | undefined, isMain: boolean) {
    const exports = originalLoad.apply(this, arguments as unknown as Parameters<LoadFunction>);
    const name = packageNameOf(request);
    if (!name || !tracked.has(name) || !isApplicationCode(parent, config)) return exports;
    if ((typeof exports !== 'object' && typeof exports !== 'function') || exports === null) return exports;

    try {
      let byRequest = wrapped.get(exports);
      if (!byRequest) {
        byRequest = new Map();
        wrapped.set(exports, byRequest);
      }
      const cached = byRequest.get(request);
      if (cached !== undefined) return cached;
      const resolvedFile = internals._resolveFilename(request, parent, isMain);
      const recorder = recorderFor(name, resolvedFile);
      if (!recorder) return exports;
      const proxy = recorder.wrapModule(exports, request);
      byRequest.set(request, proxy);
      return proxy;
    } catch (error) {
      log(`failed to wrap ${request}: ${(error as Error).message}`);
      return exports;
    }
  };

  const installation: Installation = { config, store, recorders };
  globalState[INSTALLED] = installation;
  log(`watching ${config.packages.join(', ')} -> ${config.dir}`);
  return installation;
}

install();
