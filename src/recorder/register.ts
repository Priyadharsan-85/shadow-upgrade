/**
 * Preload script: `node --require shadow-upgrade/register app.js`
 * (the `shadow-upgrade record` command sets this up for you).
 *
 * Hooks `require` so the packages listed in SHADOW_PACKAGES are wrapped by a
 * Recorder the first time application code loads them. Where Node has
 * synchronous module hooks (22.15+, 23.5+), `import` from application code is
 * redirected to a small generated module that re-exports the same recording
 * proxies.
 */
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPackageRoot, owningPackage, packageNameOf, readPackageJson } from '../pkg';
import { createRedactor } from '../redact';
import { RECORDING_FORMAT, type SessionMeta } from '../types';
import { loadConfig, type RecorderConfig } from './config';
import { newSessionId, RecordingStore } from './store';
import { isPathSpecifier, isRunnerLoader, packageSpecifier } from './specifiers';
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

/** Prefix of the generated modules that stand in for an imported package. */
export const ESM_SHIM_PREFIX = 'shadow-upgrade-esm:';
const ESM_EXPORTS = Symbol.for('shadow-upgrade.esm');

interface ResolveResult {
  url: string;
  format?: string | null;
  shortCircuit?: boolean;
}
interface ResolveContext {
  conditions?: string[];
  parentURL?: string;
}
interface LoadResult {
  format: string;
  source?: string;
  shortCircuit?: boolean;
}
interface SyncHooks {
  resolve(specifier: string, context: ResolveContext, nextResolve: (specifier: string, context: ResolveContext) => ResolveResult): ResolveResult;
  load(url: string, context: object, nextLoad: (url: string, context: object) => LoadResult): LoadResult;
}
type RegisterHooks = (hooks: SyncHooks) => unknown;

const isModuleNamespace = (value: unknown): value is Record<string, unknown> => Object.prototype.toString.call(value) === '[object Module]';
const isPlainObject = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
};

/** The source of the module that stands in for an imported package. */
export function esmShimSource(id: number, names: readonly string[]): string {
  const lines = [`const recorded = globalThis[Symbol.for('shadow-upgrade.esm')](${id});`];
  names.forEach((name, i) => {
    lines.push(`const v${i} = recorded[${JSON.stringify(name)}];`, `export { v${i} as ${JSON.stringify(name)} };`);
  });
  return `${lines.join('\n')}\n`;
}

/** The file a bare `import '<name>'` resolves to from the same importer, or undefined. */
function entryFileOf(
  name: string,
  context: ResolveContext,
  nextResolve: (specifier: string, context: ResolveContext) => ResolveResult,
): string | undefined {
  try {
    const entry = nextResolve(name, context);
    return entry.url.startsWith('file:') ? fileURLToPath(entry.url) : undefined;
  } catch {
    return undefined;
  }
}

function isApplicationFile(file: string | undefined, config: RecorderConfig): boolean {
  if (!file) return true;
  if (file.startsWith(OWN_DIST)) return false;
  return config.includeDependencies || !/[\\/]node_modules[\\/]/.test(file);
}

function isApplicationCode(parent: NodeModule | undefined, config: RecorderConfig): boolean {
  return isApplicationFile(parent?.filename, config);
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
  /**
   * With --debug, says once per package why a tracked package loaded by
   * another package is not recorded: the most common reason for an empty recording.
   */
  const explained = new Set<string>();
  const logNotApplicationCode = (name: string, file: string | undefined) => {
    if (!config.debug || !file || file.startsWith(OWN_DIST) || explained.has(name)) return;
    explained.add(name);
    const loader = owningPackage(file);
    log(`not recording ${name} where ${loader ? `another package (${loader})` : 'a dependency'} loads it; only your own code is recorded. Add --include-dependencies to record it there too.`);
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

  internals._load = function shadowLoad(this: unknown, request: string, parent: NodeModule | undefined, isMain: boolean) {
    const exports = originalLoad.apply(this, arguments as unknown as Parameters<LoadFunction>);
    const name = packageNameOf(request);
    if (!name || !tracked.has(name)) return exports;
    if (!isApplicationCode(parent, config)) {
      logNotApplicationCode(name, parent?.filename);
      return exports;
    }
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

  installEsmHooks();

  /**
   * Records packages that application code imports. The package is loaded with
   * require() (which also loads ES modules on current Node), so the generated
   * module shares its single instance with everything else that imports it.
   */
  function installEsmHooks(): void {
    const registerHooks = (Module as unknown as { registerHooks?: RegisterHooks }).registerHooks;
    if (typeof registerHooks !== 'function') {
      log('ES module imports are not recorded on this Node (needs 22.15 or newer)');
      return;
    }
    const requireOriginal = createRequire(__filename);
    const shims: { exports: Record<string, unknown>; names: string[] }[] = [];
    const shimUrls = new Map<string, string>();
    (globalThis as { [ESM_EXPORTS]?: (id: number) => unknown })[ESM_EXPORTS] = (id) => shims[id]?.exports;

    const buildShim = (name: string, specifier: string, file: string): string | undefined => {
      const original: unknown = requireOriginal(file);
      const recorder = recorderFor(name, file);
      if (!recorder) return undefined;
      const namespace = isModuleNamespace(original);
      const defaultValue: unknown = namespace ? original.default : original;
      const wrappedDefault = recorder.wrapModule(defaultValue, specifier);
      const source = (namespace ? original : defaultValue) as Record<string, unknown>;
      const members = (namespace ? recorder.wrapModule({ ...original }, specifier) : wrappedDefault) as Record<string, unknown>;
      const canHaveMembers = (typeof source === 'object' && source !== null) || typeof source === 'function';
      const names = [...new Set([...(namespace ? [] : ['default']), ...(canHaveMembers ? Object.keys(source) : [])])];
      const reexported: Record<string, unknown> = {};
      for (const exported of names) {
        if (exported === 'default') {
          reexported.default = wrappedDefault;
          continue;
        }
        const raw = source[exported];
        // Functions and namespaces come through the recorder. Constants are bound
        // once at import time, so there is no later read to record.
        reexported[exported] = typeof raw === 'function' || isPlainObject(raw) ? members[exported] : raw;
      }
      const id = shims.push({ exports: reexported, names }) - 1;
      return `${ESM_SHIM_PREFIX}${id}`;
    };

    registerHooks({
      resolve(specifier, context, nextResolve) {
        const result = nextResolve(specifier, context);
        try {
          // require() is handled by the Module._load hook above.
          if (context.conditions?.includes('require')) return result;
          if (!result.url.startsWith('file:')) return result;
          // A file path inside node_modules/<package>/ is that package too: Vitest's module
          // runner imports dependencies as /app/node_modules/<package>/index.js.
          const byPath = isPathSpecifier(specifier) ? owningPackage(fileURLToPath(result.url)) : undefined;
          const name = byPath ?? packageNameOf(specifier);
          if (!name || !tracked.has(name)) return result;
          const parentFile = context.parentURL?.startsWith('file:') ? fileURLToPath(context.parentURL) : undefined;
          if (!parentFile) return result;
          if (!isApplicationFile(parentFile, config) && !isRunnerLoader(parentFile)) {
            logNotApplicationCode(name, parentFile);
            return result;
          }
          // Recorded under a name replay can load: the package, or <package>/<file> for another file.
          const recordedAs = byPath ? packageSpecifier(fileURLToPath(result.url), name, entryFileOf(name, context, nextResolve)) : specifier;
          const key = `${result.url}\0${recordedAs}`;
          let url = shimUrls.get(key);
          if (!url) {
            url = buildShim(name, recordedAs, fileURLToPath(result.url));
            if (!url) return result;
            shimUrls.set(key, url);
          }
          return { url, format: 'module', shortCircuit: true };
        } catch (error) {
          log(`not recording the import of ${specifier}: ${(error as Error).message}`);
          return result;
        }
      },
      load(url, context, nextLoad) {
        if (!url.startsWith(ESM_SHIM_PREFIX)) return nextLoad(url, context);
        const id = Number(url.slice(ESM_SHIM_PREFIX.length));
        return { format: 'module', source: esmShimSource(id, shims[id]?.names ?? []), shortCircuit: true };
      },
    });
  }

  const installation: Installation = { config, store, recorders };
  globalState[INSTALLED] = installation;
  log(`watching ${config.packages.join(', ')} -> ${config.dir}`);
  return installation;
}

install();
