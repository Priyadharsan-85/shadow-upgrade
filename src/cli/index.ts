#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { AnalyzeError } from '../analyze';
import { shouldUseColor } from '../report';
import { checkCommand } from './commands/check';
import { recordCommand } from './commands/record';
import { reviewCommand } from './commands/review';
import { cleanCommand, statsCommand } from './commands/stats';
import { UsageError, type CliContext } from './context';

export const HELP = `shadow-upgrade: catch silent breaking changes before you merge a dependency upgrade.

Usage: shadow-upgrade <command> [options]

Commands:
  record -- <command>   Run your app or tests and record how it uses its dependencies
  check <package>       Replay recorded calls on a new version and report what changed
  review --base <rev>   Check every upgraded dependency in a pull request (for CI)
  stats                 List what has been recorded
  clean                 Delete recordings

Run "shadow-upgrade <command> --help" for the options of a command.

Quick start:
  npx shadow-upgrade record -- npm test
  npx shadow-upgrade check dayjs --to latest
`;

/** Version of this tool, read from the nearest package.json named "shadow-upgrade". */
export function version(): string {
  let dir = __dirname;
  for (;;) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string; version?: string };
      if (manifest.name === 'shadow-upgrade' && manifest.version) return manifest.version;
    } catch {
      // keep walking up
    }
    const parent = path.dirname(dir);
    if (parent === dir) return 'unknown';
    dir = parent;
  }
}

export async function main(argv: string[], ctx: CliContext): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case 'record':
        return await recordCommand(rest, ctx);
      case 'check':
        return await checkCommand(rest, ctx);
      case 'review':
        return await reviewCommand(rest, ctx);
      case 'stats':
        return statsCommand(rest, ctx);
      case 'clean':
        return cleanCommand(rest, ctx);
      case 'version':
      case '--version':
      case '-v':
        ctx.stdout(`${version()}\n`);
        return 0;
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        ctx.stdout(HELP);
        return 0;
      default:
        throw new UsageError(`Unknown command "${command}"`);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      ctx.stderr(`shadow-upgrade: ${error.message}\nRun "shadow-upgrade --help" for usage.\n`);
    } else if (error instanceof AnalyzeError) {
      ctx.stderr(`shadow-upgrade: ${error.message}\n`);
    } else {
      ctx.stderr(`shadow-upgrade: ${(error as Error)?.message ?? String(error)}\n`);
      if (ctx.env.SHADOW_DEBUG) ctx.stderr(`${(error as Error)?.stack ?? ''}\n`);
    }
    return 2;
  }
}

if (require.main === module) {
  const ctx: CliContext = {
    cwd: process.cwd(),
    env: process.env,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    color: shouldUseColor(process.stdout),
  };
  main(process.argv.slice(2), ctx).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${String(error)}\n`);
      process.exitCode = 2;
    },
  );
}
