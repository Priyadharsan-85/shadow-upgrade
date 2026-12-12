import { spawn } from 'node:child_process';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { displayPath } from '../../callsite';
import { readPackageJson } from '../../pkg';
import { ENV } from '../../recorder/config';
import { PROJECT_URL } from '../../report';
import { listRecorded } from '../../recordings';
import { quoteShellArg } from '../../replay/install';
import { parseFlags, parsePositiveInt, parseSampleRate, recordingsDir, UsageError, type CliContext } from '../context';
import { jestNeedsSetup, jestSetupHint, scriptsReplacingNodeOptions, scriptsRunBy } from './doctor';

export const RECORD_HELP = `Usage: shadow-upgrade record [options] -- <command...>

Runs your command (tests, dev server, a script) and records every call your
code makes into the selected packages.

Options:
  -p, --packages <list>     Comma-separated packages to record
                            (default: all "dependencies" in package.json)
      --dir <folder>        Where recordings are stored (default: .shadow)
      --max-calls <n>       Calls stored per package per process (default: 20000)
      --sample <rate>       Record only this share of call chains, e.g. 0.05 or 5%
                            (default: all). For long runs against real traffic
      --include-dependencies  Also record calls made by other packages
      --no-redact           Do not redact secrets (not recommended)
      --redact-keys <list>  Extra sensitive key words, e.g. aadhaar,pan
      --debug               Log what the recorder does

Examples:
  shadow-upgrade record -- npm test
  shadow-upgrade record -p dayjs,lodash -- node server.js
  shadow-upgrade record --sample 5% -- node server.js
`;

/**
 * Fails before running the command when recordings cannot be written there,
 * instead of running it and reporting "no calls were recorded".
 */
export function ensureWritable(dir: string, cwd: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
  } catch (error) {
    throw new Error(`Cannot write recordings to ${displayPath(dir, cwd)}: ${(error as Error).message.split('\n')[0]}. Choose another folder with --dir.`);
  }
}

/** The troubleshooting guide's section for an empty recording. */
export const TROUBLESHOOTING_URL = `${PROJECT_URL}/blob/main/docs/troubleshooting.md#no-calls-were-recorded`;

/** Why nothing may have been recorded, for this Node version. */
export function noCallsHint(hasModuleHooks = typeof (Module as unknown as { registerHooks?: unknown }).registerHooks === 'function'): string {
  return hasModuleHooks
    ? 'Does the command load these packages with require() or import from your own code?'
    : `Does the command load these packages with require()? Packages loaded with import are recorded only on Node 22.15 or newer (this is ${process.version}).`;
}

export function registerScriptPath(): string {
  return path.resolve(__dirname, '..', '..', 'recorder', 'register.js');
}

/** Adds `--require <file>` to NODE_OPTIONS. Forward slashes avoid backslash escaping on Windows. */
export function withRequire(existing: string | undefined, file: string): string {
  const flag = `--require "${file.replace(/\\/g, '/')}"`;
  return existing && existing.trim() !== '' ? `${existing} ${flag}` : flag;
}

/** One argument containing spaces is treated as a full command line, e.g. "npm test". */
export function commandLine(command: readonly string[]): string {
  if (command.length === 1 && /\s/.test(command[0] as string)) return command[0] as string;
  return command.map((arg) => quoteShellArg(arg)).join(' ');
}

function run(command: string, cwd: string, env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd, env, shell: true, stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

/** The flags `recordCommand` accepts; every one is described in its help. */
export const RECORD_FLAGS = {
  packages: { type: 'string', short: 'p' },
  dir: { type: 'string' },
  'max-calls': { type: 'string' },
  sample: { type: 'string' },
  'include-dependencies': { type: 'boolean' },
  'no-redact': { type: 'boolean' },
  'redact-keys': { type: 'string' },
  debug: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

export async function recordCommand(argv: string[], ctx: CliContext): Promise<number> {
  const split = argv.indexOf('--');
  const flagArgs = split === -1 ? argv : argv.slice(0, split);
  const { values, positionals } = parseFlags(flagArgs, RECORD_FLAGS);
  if (values.help) {
    ctx.stdout(RECORD_HELP);
    return 0;
  }
  const command = split === -1 ? positionals : [...positionals, ...argv.slice(split + 1)];
  if (command.length === 0) throw new UsageError('Tell me what to run, e.g.: shadow-upgrade record -- npm test');

  const packages = values.packages
    ? values.packages.split(',').map((name) => name.trim()).filter(Boolean)
    : Object.keys(readPackageJson(ctx.cwd)?.dependencies ?? {});
  if (packages.length === 0) throw new UsageError('No packages to record. Pass --packages or add dependencies to package.json.');

  const dir = recordingsDir(ctx.cwd, values.dir);
  ensureWritable(dir, ctx.cwd);
  const env: NodeJS.ProcessEnv = {
    ...ctx.env,
    [ENV.packages]: packages.join(','),
    [ENV.dir]: dir,
    NODE_OPTIONS: withRequire(ctx.env.NODE_OPTIONS, registerScriptPath()),
  };
  const maxCalls = parsePositiveInt('max-calls', values['max-calls']);
  if (maxCalls !== undefined) env[ENV.maxCalls] = String(maxCalls);
  const sample = parseSampleRate(values.sample);
  if (sample !== undefined) env[ENV.sample] = String(sample);
  if (values['include-dependencies']) env[ENV.includeDependencies] = '1';
  if (values['no-redact']) env[ENV.redact] = 'off';
  if (values['redact-keys']) env[ENV.redactKeys] = values['redact-keys'];
  if (values.debug) env[ENV.debug] = '1';

  ctx.stderr(`shadow-upgrade: recording ${packages.join(', ')} into ${displayPath(dir, ctx.cwd)}\n`);
  const code = await run(commandLine(command), ctx.cwd, env);

  // A package that was loaded but never called leaves an empty version folder: that is "nothing recorded".
  const recorded = listRecorded(dir).filter((entry) => packages.includes(entry.pkg) && entry.calls > 0);
  if (recorded.length === 0) {
    // The most specific cause first: a script that replaces the NODE_OPTIONS the recorder is loaded with.
    // Only the scripts this command runs: others cannot have replaced the preload.
    const scripts = readPackageJson(ctx.cwd)?.scripts;
    const ran = new Set(scriptsRunBy(commandLine(command), scripts));
    const overriding = scriptsReplacingNodeOptions(scripts).filter((name) => ran.has(name));
    if (overriding.length > 0) {
      ctx.stderr(
        `shadow-upgrade: the ${overriding.join(', ')} script${overriding.length === 1 ? ' sets NODE_OPTIONS and replaces' : 's set NODE_OPTIONS and replace'} the recorder's preload. Keep the existing value: NODE_OPTIONS="$NODE_OPTIONS …"\n`,
      );
    }
    // The command, or a script it runs, starts Jest without the setup file.
    const commands = [commandLine(command), ...[...ran].map((name) => String((scripts as Record<string, unknown>)[name]))];
    if (jestNeedsSetup(ctx.cwd, readPackageJson(ctx.cwd), commands)) ctx.stderr(`shadow-upgrade: this runs Jest: ${jestSetupHint(commands)}\n`);
    ctx.stderr(`shadow-upgrade: no calls were recorded. ${noCallsHint()}\nSee ${TROUBLESHOOTING_URL}\n`);
  } else {
    for (const entry of recorded) {
      ctx.stderr(`shadow-upgrade: ${entry.pkg}@${entry.version}: ${entry.calls} calls (${entry.replayable} replayable) in ${entry.sessions} session(s)\n`);
    }
    const first = recorded.find((entry) => entry.replayable > 0);
    if (first) ctx.stderr(`shadow-upgrade: next, check an upgrade: shadow-upgrade check ${first.pkg} --to <version>\n`);
  }
  return code;
}
