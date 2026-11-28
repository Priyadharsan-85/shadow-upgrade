import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { LOCKFILES, lookupFor, npmLookup, type LockLookup, type NpmLockfile } from './lockfiles';
import type { PackageJson } from './pkg';

export interface DependencyChange {
  name: string;
  from: string;
  to: string;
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
export function directDependencyVersions(manifest: PackageJson | undefined, lock: NpmLockfile | LockLookup | undefined): Map<string, string> {
  const lookup = typeof lock === 'function' ? lock : lock ? npmLookup(lock) : undefined;
  const result = new Map<string, string>();
  const declared = { ...(manifest?.dependencies ?? {}), ...((manifest?.optionalDependencies as Record<string, string> | undefined) ?? {}) };
  for (const [name, range] of Object.entries(declared)) {
    result.set(name, lookup?.(name, range) ?? cleanRange(range));
  }
  return result;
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

/** Direct dependencies whose version differs between two revisions. */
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
  const versionsAt = (revision: string | undefined) => directDependencyVersions(parseJson<PackageJson>(read(revision, 'package.json')), lockAt(revision));

  const baseManifest = read(options.base, 'package.json');
  if (baseManifest === undefined) {
    throw new Error(`Could not read package.json at "${options.base}". Is the revision fetched? (in CI use fetch-depth: 0)`);
  }
  return diffDependencies(versionsAt(options.base), versionsAt(options.head));
}
