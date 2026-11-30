/**
 * Exact versions of direct dependencies from npm, pnpm and yarn lockfiles.
 *
 * The parsers read only what they need, line by line, so there is no YAML
 * dependency. Anything they do not understand yields `undefined`, and the
 * caller falls back to the range in package.json.
 */

/**
 * Finds the locked version of a direct dependency declared as `name: range`.
 * `importer` is the workspace folder that declares it, relative to the root
 * (`.` for the root package).
 */
export type LockLookup = (name: string, range: string, importer?: string) => string | undefined;

export interface NpmLockfile {
  packages?: Record<string, { version?: string }>;
  dependencies?: Record<string, { version?: string }>;
}

/** The lockfiles that are tried, in order. The first one present wins. */
export const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock'] as const;
export type LockfileName = (typeof LOCKFILES)[number];

const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** An installable exact version, or undefined (links, workspaces, git URLs...). */
function exact(version: string | undefined): string | undefined {
  return version !== undefined && EXACT.test(version) ? version : undefined;
}

const unquote = (text: string): string => text.trim().replace(/^(['"])(.*)\1$/, '$2');
const indentOf = (line: string): number => line.length - line.trimStart().length;
const isBlank = (line: string): boolean => line.trim() === '' || line.trimStart().startsWith('#');

/** package-lock.json and npm-shrinkwrap.json, lockfile versions 1 to 3. */
export function npmLookup(lock: NpmLockfile): LockLookup {
  return (name, _range, importer = '.') => {
    // A workspace's own copy (a different version than the root's) is nested under its folder.
    const nested = importer === '.' ? undefined : lock.packages?.[`${importer}/node_modules/${name}`]?.version;
    return exact(nested ?? lock.packages?.[`node_modules/${name}`]?.version ?? lock.dependencies?.[name]?.version);
  };
}

/**
 * pnpm-lock.yaml: v5 (`name: 1.2.3_peer@1`), v6 (top-level `dependencies:` with
 * `specifier`/`version`) and v9 (the same under `importers: .:`). Workspace
 * lockfiles list each workspace folder under `importers:`.
 */
export function pnpmLookup(text: string): LockLookup {
  const lines = text.split(/\r?\n/);
  const hasImporters = lines.some((line) => /^importers:\s*$/.test(line));
  const cache = new Map<string, Map<string, string>>();
  const versionsOf = (importer: string): Map<string, string> => {
    let versions = cache.get(importer);
    if (!versions) {
      versions = hasImporters ? importerVersions(lines, importer) : importer === '.' ? sectionVersions(lines, 0, lines.length, 0) : new Map<string, string>();
      cache.set(importer, versions);
    }
    return versions;
  };
  // Strip peer suffixes: `1.2.3(react@18.2.0)` (v6+) and `1.2.3_react@18.2.0` (v5).
  return (name, _range, importer = '.') => exact(versionsOf(importer).get(name)?.replace(/[(_].*$/, ''));
}

/** The versions listed for one `importers:` entry (v6 workspaces, v9). */
function importerVersions(lines: string[], importer: string): Map<string, string> {
  const importers = lines.findIndex((line) => /^importers:\s*$/.test(line));
  const header = lines.findIndex((line, i) => {
    if (i <= importers || indentOf(line) !== 2) return false;
    const match = /^ {2}(.+?)\s*:\s*$/.exec(line);
    return !!match && unquote(match[1] ?? '') === importer;
  });
  if (header < 0) return new Map();
  let end = lines.findIndex((line, i) => i > header && !isBlank(line) && indentOf(line) <= 2);
  if (end < 0) end = lines.length;
  return sectionVersions(lines, header + 1, end, 4);
}

/** `dependencies:` and `optionalDependencies:` at indent `base`, between `start` and `end`. */
function sectionVersions(lines: string[], start: number, end: number, base: number): Map<string, string> {
  const versions = new Map<string, string>();
  for (const section of ['dependencies', 'optionalDependencies']) {
    const header = lines.findIndex((line, i) => i >= start && i < end && line === `${' '.repeat(base)}${section}:`);
    if (header < 0) continue;
    let current: string | undefined;
    for (let i = header + 1; i < end; i++) {
      const line = lines[i] ?? '';
      if (isBlank(line)) continue;
      const indent = indentOf(line);
      if (indent <= base) break;
      const match = /^(\s*)((?:'[^']*'|"[^"]*"|[^:\s][^:]*?)):\s*(.*)$/.exec(line);
      if (!match) continue;
      const key = unquote(match[2] ?? '');
      const value = unquote(match[3] ?? '');
      if (indent === base + 2) {
        current = key;
        // v5: `name: 1.2.3` or `name: 1.2.3_react@18.2.0`
        if (value !== '') versions.set(key, value);
      } else if (indent === base + 4 && current !== undefined && key === 'version') {
        versions.set(current, value);
      }
    }
  }
  return versions;
}

/**
 * yarn.lock: classic v1 (`name@range:` / `version "1.2.3"`) and Berry v2+
 * (`"name@npm:range":` / `version: 1.2.3`).
 */
export function yarnLookup(text: string): LockLookup {
  const byDescriptor = new Map<string, string>();
  const byName = new Map<string, Set<string>>();
  let descriptors: string[] = [];

  for (const line of text.split(/\r?\n/)) {
    if (isBlank(line)) continue;
    if (indentOf(line) === 0) {
      descriptors = line.endsWith(':') && !line.startsWith('__metadata') ? line.slice(0, -1).split(',').map(unquote) : [];
      continue;
    }
    const match = /^ {2}version:?\s+(.+)$/.exec(line);
    if (!match || descriptors.length === 0) continue;
    const version = unquote(match[1] ?? '');
    for (const descriptor of descriptors) {
      byDescriptor.set(descriptor, version);
      const at = descriptor.indexOf('@', 1);
      if (at > 0) {
        const name = descriptor.slice(0, at);
        if (!byName.has(name)) byName.set(name, new Set());
        byName.get(name)?.add(version);
      }
    }
    descriptors = [];
  }

  return (name, range) => {
    const direct = byDescriptor.get(`${name}@${range}`) ?? byDescriptor.get(`${name}@npm:${range}`);
    if (direct !== undefined) return exact(direct);
    // The range was written differently in the lockfile; use it only if there is a single candidate.
    const candidates = byName.get(name);
    return candidates?.size === 1 ? exact([...candidates][0]) : undefined;
  };
}

/** Builds the lookup for a lockfile's contents, or undefined if it cannot be parsed. */
export function lookupFor(file: LockfileName, text: string): LockLookup | undefined {
  try {
    if (file === 'pnpm-lock.yaml') return pnpmLookup(text);
    if (file === 'yarn.lock') return yarnLookup(text);
    return npmLookup(JSON.parse(text) as NpmLockfile);
  } catch {
    return undefined;
  }
}
