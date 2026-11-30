import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { LOCKFILES, lookupFor, npmLookup, type LockLookup, type NpmLockfile } from './lockfiles';
import type { PackageJson } from './pkg';

export interface DependencyChange {
  name: string;
  from: string;
  to: string;
  /** In a workspace project: the folders whose package.json declares it (`.` is the root). */
  workspaces?: string[];
}

/** `^1.2.3` -> `1.2.3`; ranges that are not a single version are returned unchanged. */
export function cleanRange(range: string): string {
  const trimmed = range.trim().replace(/^[\^~=v]+/, '');
  return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/.test(trimmed) ? trimmed : range.trim();
}

/**
 * Versions of the direct runtime dependencies, preferring the exact version from
 * the lockfile: a parsed package-lock.json, or a lookup from `./lockfiles`.
 */
export function directDependencyVersions(manifest: PackageJson | undefined, lock: NpmLockfile | LockLookup | undefined, importer = '.'): Map<string, string> {
  const lookup = typeof lock === 'function' ? lock : lock ? npmLookup(lock) : undefined;
  const result = new Map<string, string>();
  const declared = { ...(manifest?.dependencies ?? {}), ...((manifest?.optionalDependencies as Record<string, string> | undefined) ?? {}) };
  for (const [name, range] of Object.entries(declared)) {
    if (typeof range !== 'string') continue;
    result.set(name, lookup?.(name, range, importer) ?? cleanRange(range));
  }
  return result;
}

/**
 * Workspace folder patterns: package.json `workspaces` (an array, or
 * `{ packages: [...] }` as yarn allows) and pnpm-workspace.yaml `packages:`.
 */
export function workspacePatterns(manifest: PackageJson | undefined, pnpmWorkspace?: string): string[] {
  const field = manifest?.workspaces as unknown;
  const fromManifest = Array.isArray(field) ? field : Array.isArray((field as { packages?: unknown } | undefined)?.packages) ? (field as { packages: unknown[] }).packages : [];
  const fromPnpm: string[] = [];
  if (pnpmWorkspace !== undefined) {
    let inPackages = false;
    for (const line of pnpmWorkspace.split(/\r?\n/)) {
      if (/^\S/.test(line)) inPackages = /^packages\s*:\s*$/.test(line);
      else if (inPackages) {
        const item = /^\s+-\s*(.+?)\s*(?:#.*)?$/.exec(line);
        if (item) fromPnpm.push((item[1] ?? '').replace(/^(['"])(.*)\1$/, '$2'));
      }
    }
  }
  return [...fromManifest, ...fromPnpm].filter((pattern): pattern is string => typeof pattern === 'string' && pattern.trim() !== '');
}

/** `packages/*` → a RegExp over folder paths. `*` is one path segment, `**` any number. */
function patternToRegExp(pattern: string): RegExp {
  const parts = pattern
    .trim()
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .split('/')
    .map((part) => (part === '**' ? '**' : part.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*/g, '[^/]*')));
  // `a/**/b` also matches `a/b`; a trailing `**` matches anything below.
  const source = parts.map((part, i) => (part !== '**' ? part : i === parts.length - 1 ? '.*' : '(?:.*/)?')).join('/').replace(/\(\?:\.\*\/\)\?\//g, '(?:.*/)?');
  return new RegExp(`^${source}$`);
}

/**
 * The workspace folders among `folders` (paths relative to the root, with `/`)
 * that match the patterns. `!pattern` excludes; `node_modules` never matches.
 */
export function matchWorkspaces(patterns: string[], folders: string[]): string[] {
  const include = patterns.filter((p) => !p.startsWith('!')).map(patternToRegExp);
  const exclude = patterns.filter((p) => p.startsWith('!')).map((p) => patternToRegExp(p.slice(1)));
  return folders
    .filter((folder) => folder !== '' && folder !== '.' && !folder.split('/').includes('node_modules'))
    .filter((folder) => include.some((re) => re.test(folder)) && !exclude.some((re) => re.test(folder)))
    .sort();
}

/** Folders containing a package.json, at a revision or (without one) in the working tree. */
function packageFolders(revision: string | undefined, cwd: string): string[] {
  const args = revision ? ['ls-tree', '-r', '--name-only', revision, '--', '.'] : ['ls-files', '--cached', '--others', '--exclude-standard', '--', '.'];
  try {
    const listing = execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    return listing
      .split(/\r?\n/)
      .filter((file) => file === 'package.json' || file.endsWith('/package.json'))
      .map((file) => path.posix.dirname(file))
      .filter((folder) => folder !== '.');
  } catch {
    return [];
  }
}

export function diffDependencies(before: Map<string, string>, after: Map<string, string>): DependencyChange[] {
  const changes: DependencyChange[] = [];
  for (const [name, to] of after) {
    const from = before.get(name);
    if (from !== undefined && from !== to) changes.push({ name, from, to });
  }
  return changes.sort((a, b) => a.name.localeCompare(b.name));
}

function parseJson<T>(text: string | undefined): T | undefined {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

/** Reads a file as it was at a git revision. Paths starting with `./` are relative to `cwd`. */
export function readAtRevision(revision: string, file: string, cwd: string): string | undefined {
  try {
    return execFileSync('git', ['show', `${revision}:./${file}`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return undefined;
  }
}

function readWorkingTree(file: string, cwd: string): string | undefined {
  try {
    return fs.readFileSync(path.join(cwd, file), 'utf8');
  } catch {
    return undefined;
  }
}

export interface DetectOptions {
  /** Revision before the change, e.g. `origin/main`. */
  base: string;
  /** Revision after the change. Defaults to the working tree. */
  head?: string;
  /** Folder that contains package.json (defaults to the current folder). */
  cwd?: string;
}

/**
 * Direct dependencies whose version differs between two revisions: the root
 * package's, and in a workspace project each workspace package's, resolved
 * from the root lockfile. The same upgrade in several workspaces is one change.
 */
export function detectDependencyChanges(options: DetectOptions): DependencyChange[] {
  const cwd = options.cwd ?? process.cwd();
  const read = (revision: string | undefined, file: string) => (revision ? readAtRevision(revision, file, cwd) : readWorkingTree(file, cwd));
  const lockAt = (revision: string | undefined): LockLookup | undefined => {
    for (const file of LOCKFILES) {
      const text = read(revision, file);
      if (text !== undefined) return lookupFor(file, text);
    }
    return undefined;
  };
  /** Versions per workspace folder (`.` is the root). */
  const versionsAt = (revision: string | undefined): Map<string, Map<string, string>> => {
    const manifest = parseJson<PackageJson>(read(revision, 'package.json'));
    const lock = lockAt(revision);
    const result = new Map([['.', directDependencyVersions(manifest, lock)]]);
    const patterns = workspacePatterns(manifest, read(revision, 'pnpm-workspace.yaml'));
    if (patterns.length === 0) return result;
    for (const folder of matchWorkspaces(patterns, packageFolders(revision, cwd))) {
      const workspace = parseJson<PackageJson>(read(revision, `${folder}/package.json`));
      if (workspace) result.set(folder, directDependencyVersions(workspace, lock, folder));
    }
    return result;
  };

  const baseManifest = read(options.base, 'package.json');
  if (baseManifest === undefined) {
    throw new Error(`Could not read package.json at "${options.base}". Is the revision fetched? (in CI use fetch-depth: 0)`);
  }
  const before = versionsAt(options.base);
  const after = versionsAt(options.head);
  if (before.size === 1 && after.size === 1) return diffDependencies(before.get('.') ?? new Map(), after.get('.') ?? new Map());

  const merged = new Map<string, DependencyChange>();
  for (const [folder, versions] of after) {
    for (const change of diffDependencies(before.get(folder) ?? new Map(), versions)) {
      const key = `${change.name}\0${change.from}\0${change.to}`;
      const existing = merged.get(key);
      if (existing) existing.workspaces?.push(folder);
      else merged.set(key, { ...change, workspaces: [folder] });
    }
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}
