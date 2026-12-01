import fs from 'node:fs';
import path from 'node:path';

/**
 * Returns the package name of a bare module specifier:
 * `lodash/fp` -> `lodash`, `@scope/pkg/sub` -> `@scope/pkg`.
 * Relative paths, absolute paths, URLs and Node built-ins return undefined.
 */
export function packageNameOf(request: string): string | undefined {
  if (!request || request.startsWith('.') || request.startsWith('/') || request.startsWith('node:') || request.startsWith('#')) {
    return undefined;
  }
  if (path.isAbsolute(request) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(request)) return undefined;
  const parts = request.split('/');
  if (request.startsWith('@')) {
    return parts.length >= 2 && parts[1] ? `${parts[0]}/${parts[1]}` : undefined;
  }
  return parts[0] || undefined;
}

export interface PackageJson {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
}

export function readPackageJson(dir: string): PackageJson | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as PackageJson;
  } catch {
    return undefined;
  }
}

/** Walks up from a resolved module file to the root folder of the named package. */
export function findPackageRoot(resolvedFile: string, name: string): string | undefined {
  let dir = path.dirname(resolvedFile);
  for (;;) {
    const pkg = readPackageJson(dir);
    if (pkg?.name === name) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Folder-safe form of a package name: `@scope/pkg` -> `@scope+pkg`. */
export function safePackageName(name: string): string {
  return name.replace(/\//g, '+');
}

export function packageDir(root: string, name: string): string {
  return path.join(root, 'node_modules', ...name.split('/'));
}

/** The package a file in node_modules belongs to (`@scope/name` or `name`), for messages. */
export function owningPackage(file: string): string | undefined {
  const parts = file.split(/[\\/]/);
  const at = parts.lastIndexOf('node_modules');
  if (at < 0) return undefined;
  const first = parts[at + 1];
  if (!first) return undefined;
  return first.startsWith('@') && parts[at + 2] ? `${first}/${parts[at + 2]}` : first;
}
