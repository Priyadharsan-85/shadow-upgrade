import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packageDir, readPackageJson } from '../pkg';

/** Where to get a package version from. */
export type Source =
  /** Anything npm accepts after `name@`: a version, a range or a dist-tag. */
  | { kind: 'npm'; spec: string }
  /** A local folder containing the package (useful for testing unreleased versions). */
  | { kind: 'dir'; path: string };

export interface Installed {
  name: string;
  /** Sandbox folder; the package lives in `<dir>/node_modules/<name>`. */
  dir: string;
  version: string;
}

export interface InstallOptions {
  /** Folder that keeps sandboxes between runs. */
  cacheDir?: string;
  /** Reinstall even if a cached sandbox exists. */
  force?: boolean;
  /** Extra arguments for `npm install`, e.g. `--registry=...`. */
  npmArgs?: string[];
}

export function defaultCacheDir(): string {
  return path.join(os.tmpdir(), 'shadow-upgrade', 'sandboxes');
}

export function describeSource(source: Source): string {
  return source.kind === 'npm' ? source.spec : source.path;
}

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function sandboxName(name: string, source: Source): string {
  const id = source.kind === 'npm' ? source.spec : `dir-${createHash('sha1').update(path.resolve(source.path)).digest('hex').slice(0, 12)}`;
  return `${name}@${id}`.replace(/[^A-Za-z0-9@._-]/g, '_');
}

/** Quotes one argument for the platform shell used by `spawn(..., { shell: true })`. */
export function quoteShellArg(arg: string, platform: NodeJS.Platform = process.platform): string {
  // `^` and `%` are special to cmd.exe, so they are only safe inside quotes.
  if (/^[A-Za-z0-9_@+=:,./~-]+$/.test(arg)) return arg;
  if (platform === 'win32') return `"${arg.replace(/"/g, '\\"')}"`;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function runNpm(args: string[], cwd: string): Promise<void> {
  const command = ['npm', ...args].map((arg) => quoteShellArg(arg)).join(' ');
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd, shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-8000);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`npm ${args.join(' ')} failed with exit code ${code}\n${output.trim()}`));
    });
  });
}

function copyPackage(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, dereference: true, filter: (src) => path.basename(src) !== '.git' });
}

/**
 * Installs one version of a package into its own sandbox folder.
 * Install scripts are never run (`--ignore-scripts`).
 */
export async function installPackage(name: string, source: Source, options: InstallOptions = {}): Promise<Installed> {
  const cacheDir = options.cacheDir ?? defaultCacheDir();
  const dir = path.join(cacheDir, sandboxName(name, source));
  const target = packageDir(dir, name);

  const cacheable = source.kind === 'npm' && EXACT_VERSION.test(source.spec);
  const cached = readPackageJson(target);
  if (!options.force && cacheable && cached?.name === name && cached.version) {
    return { name, dir, version: cached.version };
  }

  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({ name: 'shadow-upgrade-sandbox', private: true }, null, 2)}\n`);

  if (source.kind === 'dir') {
    const from = path.resolve(source.path);
    const manifest = readPackageJson(from);
    if (!manifest) throw new Error(`No package.json found in ${from}`);
    if (manifest.name !== name) throw new Error(`${from} contains "${manifest.name}", expected "${name}"`);
    copyPackage(from, target);
  } else {
    await runNpm(
      ['install', `${name}@${source.spec}`, '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--omit=dev', '--loglevel=error', ...(options.npmArgs ?? [])],
      dir,
    );
  }

  const installed = readPackageJson(target);
  if (!installed?.version) throw new Error(`Installing ${name}@${describeSource(source)} did not produce ${target}`);
  return { name, dir, version: installed.version };
}
