import path from 'node:path';

/**
 * Test runners that load modules on behalf of the code under test. Vitest's
 * module runner imports dependencies from its own files in node_modules, but
 * for the test and the app code it runs.
 */
const RUNNER_LOADERS = /[\\/]node_modules[\\/](?:vite-node|vitest|@vitest[\\/][^\\/]+)[\\/]/;

export function isRunnerLoader(file: string): boolean {
  return RUNNER_LOADERS.test(file);
}

/** Whether `specifier` names a file (a path or a file URL) instead of a package. */
export function isPathSpecifier(specifier: string): boolean {
  return specifier.startsWith('file:') || specifier.startsWith('/') || /^[A-Za-z]:[\\/]/.test(specifier);
}

/**
 * For a file inside node_modules/<name>/, the specifier to record it under:
 * the package name for its main entry, `<name>/<path>` for another file.
 */
export function packageSpecifier(file: string, name: string, entryFile: string | undefined): string {
  if (entryFile && path.resolve(entryFile) === path.resolve(file)) return name;
  const marker = `${path.sep}node_modules${path.sep}${name.split('/').join(path.sep)}${path.sep}`;
  const at = path.resolve(file).lastIndexOf(marker);
  return at < 0 ? name : `${name}/${path.resolve(file).slice(at + marker.length).split(path.sep).join('/')}`;
}
