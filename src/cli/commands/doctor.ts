import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { displayPath } from '../../callsite';
import { LOCKFILES } from '../../lockfiles';
import { packageDir, readPackageJson } from '../../pkg';
import { listRecorded } from '../../recordings';
import { sandboxSupported } from '../../replay/runner';
import { parseFlags, recordingsDir, UsageError, type CliContext } from '../context';

export const DOCTOR_HELP = `Usage: shadow-upgrade doctor [options]

Checks that this project and this Node can record and replay: the Node version
(import recording, the replay sandbox), package.json and its lockfile, the
recordings folder, and git (for review). Exits with 1 when something would
stop shadow-upgrade from working.

Options:
      --dir <folder>   Recordings folder (default: .shadow)
      --json           Print the checks as JSON, for scripts (same exit code)
  -h, --help           Show this help
`;

/** The flags `doctorCommand` accepts; every one is described in its help. */
export const DOCTOR_FLAGS = { dir: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } as const;

export interface DoctorCheck {
  status: 'ok' | 'warn' | 'fail';
  message: string;
}

export interface DoctorEnvironment {
  /** e.g. `22.15.0` */
  node: string;
  cwd: string;
  /** Absolute recordings folder. */
  dir: string;
  /** Whether this Node has synchronous module hooks, needed to record `import`. */
  moduleHooks: boolean;
  /** Whether `cwd` is inside a git work tree. */
  git: boolean;
  /** The date to compare end-of-life dates with (default: now). */
  today?: Date;
}

/**
 * When each Node major release stops getting security fixes
 * (https://nodejs.org/en/about/previous-releases). Update when a new release
 * line is announced.
 */
export const NODE_END_OF_LIFE: Readonly<Record<number, string>> = {
  20: '2026-04-30',
  21: '2024-06-01',
  22: '2027-04-30',
  23: '2025-06-01',
  24: '2028-04-30',
  25: '2026-06-01',
  26: '2029-04-30',
  27: '2027-06-01',
};

/** A warning when this Node major is past its end of life, naming the long-term support lines still supported. */
function endOfLifeCheck(major: number, today: Date): DoctorCheck | undefined {
  const end = NODE_END_OF_LIFE[major];
  if (!end || new Date(`${end}T00:00:00Z`) > today) return undefined;
  const supported = Object.entries(NODE_END_OF_LIFE)
    .filter(([line, date]) => Number(line) % 2 === 0 && new Date(`${date}T00:00:00Z`) > today)
    .map(([line]) => line);
  const advice = supported.length > 0 ? `: use a supported long-term release (Node ${supported.join(', ')})` : '';
  return { status: 'warn', message: `Node ${major} reached end of life on ${end} and gets no security fixes${advice}` };
}

/** The line to add to a Jest config so its tests are recorded. */
export const JEST_SETUP_HINT = 'add "setupFilesAfterEnv": ["shadow-upgrade/jest"] to the Jest config, so its tests are recorded (Jest loads modules without Node\'s loader)';

/** Create React App rejects setupFilesAfterEnv in package.json; its Jest setup is src/setupTests. */
export const CRA_JEST_SETUP_HINT = "add import 'shadow-upgrade/jest'; to src/setupTests.js (or .ts), Create React App's Jest setup, so its tests are recorded (Jest loads modules without Node's loader)";

/** Files that can load the setup file: Jest configs, and Create React App's setup. */
const JEST_CONFIGS = [
  'jest.config.js',
  'jest.config.cjs',
  'jest.config.mjs',
  'jest.config.ts',
  'jest.config.json',
  ...['js', 'jsx', 'ts', 'tsx'].map((ext) => `src/setupTests.${ext}`),
];

const RUNS_JEST = /(^|[\s/])jest(\s|$)/;
const RUNS_CRA_TESTS = /(^|[\s/])react-scripts\s+test(\s|$)/;

/** The hint for adding the setup file, for the way the commands run Jest. */
export function jestSetupHint(commands: string[]): string {
  return commands.some((command) => RUNS_CRA_TESTS.test(command)) ? CRA_JEST_SETUP_HINT : JEST_SETUP_HINT;
}

/**
 * Whether the given scripts (or command) run Jest (directly, or through
 * Create React App's `react-scripts test`) while the project does not load
 * `shadow-upgrade/jest`: package.json `jest`, a jest.config.* file, or
 * src/setupTests mentioning it.
 */
export function jestNeedsSetup(cwd: string, manifest: Record<string, unknown> | undefined, commands: string[]): boolean {
  if (!commands.some((command) => RUNS_JEST.test(command) || RUNS_CRA_TESTS.test(command))) return false;
  if (JSON.stringify(manifest?.jest ?? '').includes('shadow-upgrade/jest')) return false;
  for (const file of JEST_CONFIGS) {
    try {
      if (fs.readFileSync(path.join(cwd, file), 'utf8').includes('shadow-upgrade/jest')) return false;
    } catch {
      // no such config file
    }
  }
  return true;
}

/**
 * A warning when the commands run Jest in ES module mode
 * (`--experimental-vm-modules`) with an installed Jest older than 27, which
 * has no `jest.unstable_mockModule`: imports are then not recorded.
 */
export function jestEsmUnsupported(cwd: string, commands: string[]): string | undefined {
  if (!commands.some((command) => /--experimental-vm-modules/.test(command) && /(^|[\s/])jest(\s|$)/.test(command))) return undefined;
  const version = readPackageJson(packageDir(cwd, 'jest'))?.version;
  const major = typeof version === 'string' ? Number.parseInt(version, 10) : Number.NaN;
  if (!(major < 27)) return undefined;
  return `npm test runs Jest ${version} with ES modules (--experimental-vm-modules): imports are recorded from Jest 27, which added jest.unstable_mockModule; upgrade Jest to record them`;
}

/** `npm test`, `npm run build`, `yarn lint`, `pnpm run x` → the script name; undefined for other commands. */
function scriptOf(command: string): string | undefined {
  const words = command.trim().split(/\s+/);
  const [tool, first, second] = words;
  if (!tool || !first) return undefined;
  const manager = tool.replace(/(\.cmd|\.exe)$/i, '');
  if (!['npm', 'yarn', 'pnpm'].includes(manager)) return undefined;
  if (['test', 't', 'tst'].includes(first)) return 'test';
  if (['start', 'stop', 'restart'].includes(first)) return first;
  if (['run', 'run-script', 'rum', 'urn'].includes(first)) return second?.startsWith('-') ? undefined : second;
  // yarn and pnpm run scripts by name: `yarn lint`, `pnpm build`.
  return manager !== 'npm' && !first.startsWith('-') ? first : undefined;
}

/**
 * The package.json scripts a command runs: the script it names, its `pre` and
 * `post` scripts, and the scripts those call with `npm run` (or yarn / pnpm),
 * followed through. Empty when the command does not run a script.
 */
export function scriptsRunBy(command: string, scripts: unknown): string[] {
  if (typeof scripts !== 'object' || scripts === null) return [];
  const all = scripts as Record<string, unknown>;
  const found = new Set<string>();
  const visit = (name: string | undefined) => {
    if (!name || found.has(name) || typeof all[name] !== 'string') return;
    found.add(name);
    visit(`pre${name}`);
    visit(`post${name}`);
    // Scripts chained inside this one: `npm run build && vitest`.
    for (const part of (all[name] as string).split(/&&|\|\||;|\|/)) visit(scriptOf(part));
  };
  visit(scriptOf(command));
  return [...found].sort();
}

/**
 * The package.json scripts that set NODE_OPTIONS without keeping its current
 * value (`NODE_OPTIONS=--flag jest`, `cross-env NODE_OPTIONS=… vitest`). The
 * recorder is preloaded through NODE_OPTIONS, so those scripts would run
 * without it.
 */
export function scriptsReplacingNodeOptions(scripts: unknown): string[] {
  if (typeof scripts !== 'object' || scripts === null) return [];
  return Object.entries(scripts as Record<string, unknown>)
    .filter(([, command]) => typeof command === 'string' && /\bNODE_OPTIONS=/.test(command) && !/\$\{?NODE_OPTIONS\b|%NODE_OPTIONS%/.test(command))
    .map(([name]) => name)
    .sort();
}

/** Whether `dir` (or the nearest folder above it that exists) can be written. */
function writable(dir: string): boolean {
  let probe = dir;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) return false;
    probe = parent;
  }
  try {
    if (!fs.statSync(probe).isDirectory()) return false;
    fs.accessSync(probe, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Every check, in the order they are shown. Pure apart from reading files, so it can be tested. */
export function doctorChecks(env: DoctorEnvironment): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  const [major = 0] = env.node.split('.').map(Number);
  if (major < 20) {
    checks.push({ status: 'fail', message: `Node ${env.node}: shadow-upgrade needs Node 20 or newer.` });
  } else {
    checks.push({ status: 'ok', message: `Node ${env.node}` });
    const endOfLife = endOfLifeCheck(major, env.today ?? new Date());
    if (endOfLife) checks.push(endOfLife);
    checks.push(
      env.moduleHooks
        ? { status: 'ok', message: 'import is recorded (module hooks are available)' }
        : { status: 'warn', message: 'import is not recorded on this Node, only require(); use Node 22.15+ or 23.5+ to record ES module imports' },
    );
    checks.push(
      sandboxSupported(env.node)
        ? { status: 'ok', message: 'replay runs sandboxed (stable permission model)' }
        : { status: 'warn', message: 'check and review cannot replay safely on this Node (no sandbox): run them on Node 22.13+ or 23.5+, e.g. in CI; recording works here' },
    );
  }

  const manifest = readPackageJson(env.cwd);
  if (!manifest) {
    checks.push({ status: 'warn', message: 'no package.json here: record needs --packages, and review needs one at the repository root' });
  } else {
    const dependencies = Object.keys(manifest.dependencies ?? {});
    checks.push(
      dependencies.length > 0
        ? { status: 'ok', message: `package.json: ${dependencies.length} dependenc${dependencies.length === 1 ? 'y' : 'ies'} recorded by default` }
        : { status: 'warn', message: 'package.json has no dependencies: name the packages to record with --packages' },
    );
    const overriding = scriptsReplacingNodeOptions(manifest.scripts);
    if (overriding.length > 0) {
      checks.push({
        status: 'warn',
        message: `the ${overriding.join(', ')} script${overriding.length === 1 ? ' sets' : 's set'} NODE_OPTIONS, which replaces the recorder's preload: keep the existing value, e.g. NODE_OPTIONS="$NODE_OPTIONS --max-old-space-size=4096"`,
      });
    }
    // `npm test` runs Jest, which needs its setup file to be recorded.
    const scripts = (manifest.scripts ?? {}) as Record<string, unknown>;
    const testCommands = scriptsRunBy('npm test', scripts).map((name) => String(scripts[name]));
    if (jestNeedsSetup(env.cwd, manifest, testCommands)) checks.push({ status: 'warn', message: `npm test runs Jest: ${jestSetupHint(testCommands)}` });
    const esmWarning = jestEsmUnsupported(env.cwd, testCommands);
    if (esmWarning) checks.push({ status: 'warn', message: esmWarning });
    const lockfile = LOCKFILES.find((file) => fs.existsSync(path.join(env.cwd, file)));
    checks.push(
      lockfile
        ? { status: 'ok', message: `${lockfile}: review reads exact versions from it` }
        : { status: 'warn', message: 'no lockfile: review compares the ranges in package.json instead of exact versions' },
    );
  }

  const shown = displayPath(env.dir, env.cwd);
  if (!writable(env.dir)) {
    checks.push({ status: 'fail', message: `recordings folder ${shown} cannot be written: choose another with --dir` });
  } else {
    const recorded = listRecorded(env.dir);
    const packages = new Set(recorded.map((entry) => entry.pkg));
    checks.push(
      recorded.length > 0
        ? { status: 'ok', message: `recordings in ${shown}: ${packages.size} package${packages.size === 1 ? '' : 's'}, ${recorded.length} version${recorded.length === 1 ? '' : 's'}` }
        : { status: 'warn', message: `no recordings in ${shown} yet: run shadow-upgrade record -- <your test command>` },
    );
    const declared = new Set([...Object.keys(manifest?.dependencies ?? {}), ...Object.keys((manifest?.optionalDependencies as Record<string, string> | undefined) ?? {})]);
    const stale = manifest ? [...packages].filter((pkg) => !declared.has(pkg)).sort() : [];
    if (stale.length > 0) {
      checks.push({ status: 'warn', message: `recorded but no longer a dependency: ${stale.join(', ')} (shadow-upgrade clean <package> deletes them)` });
    }
    // Recordings of an older (or newer) version than the one installed make checks start from
    // a version the project no longer runs: results that differ show up as unstable.
    for (const pkg of [...packages].filter((name) => declared.has(name)).sort()) {
      const installed = readPackageJson(packageDir(env.cwd, pkg))?.version;
      const versions = recorded.filter((entry) => entry.pkg === pkg).map((entry) => entry.version);
      if (installed && !versions.includes(installed)) {
        checks.push({
          status: 'warn',
          message: `${pkg}: recorded ${versions.join(', ')}, installed ${installed}; record again so checks start from the version you run`,
        });
      }
    }
  }

  checks.push(env.git ? { status: 'ok', message: 'git work tree: review can compare revisions' } : { status: 'warn', message: 'not a git work tree: review needs git to compare revisions' });
  return checks;
}

function insideGitWorkTree(cwd: string): boolean {
  try {
    return execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true';
  } catch {
    return false;
  }
}

const MARK: Record<DoctorCheck['status'], string> = { ok: '✓', warn: '!', fail: '✗' };

export function doctorCommand(argv: string[], ctx: CliContext): number {
  const { values, positionals } = parseFlags(argv, DOCTOR_FLAGS);
  if (values.help) {
    ctx.stdout(DOCTOR_HELP);
    return 0;
  }
  if (positionals.length > 0) throw new UsageError(`Unexpected argument "${positionals[0]}"`);
  const checks = doctorChecks({
    node: process.versions.node,
    cwd: ctx.cwd,
    dir: recordingsDir(ctx.cwd, values.dir),
    moduleHooks: typeof (Module as unknown as { registerHooks?: unknown }).registerHooks === 'function',
    git: insideGitWorkTree(ctx.cwd),
  });
  const failed = checks.filter((check) => check.status === 'fail').length;
  if (values.json) {
    ctx.stdout(`${JSON.stringify({ ready: failed === 0, checks }, null, 2)}\n`);
    return failed > 0 ? 1 : 0;
  }
  ctx.stdout(`${checks.map((check) => `${MARK[check.status]} ${check.message}`).join('\n')}\n`);
  const warned = checks.filter((check) => check.status === 'warn').length;
  ctx.stdout(failed > 0 ? `\n${failed} problem${failed === 1 ? '' : 's'} to fix before shadow-upgrade can work here.\n` : warned > 0 ? `\nReady, with ${warned} warning${warned === 1 ? '' : 's'}.\n` : '\nReady.\n');
  return failed > 0 ? 1 : 0;
}
