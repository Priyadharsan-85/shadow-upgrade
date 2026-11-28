import fs from 'node:fs';
import path from 'node:path';
import { displayPath } from '../../callsite';
import { RECORDINGS_DIR } from '../../recorder/store';
import { listRecorded } from '../../recordings';
import { parseFlags, recordingsDir, type CliContext } from '../context';

export const STATS_HELP = `Usage: shadow-upgrade stats [--dir <folder>]

Lists the recorded packages, versions and number of calls.
`;

export const CLEAN_HELP = `Usage: shadow-upgrade clean [--dir <folder>]

Deletes all recordings in the folder (default: .shadow).
`;

export function statsCommand(argv: string[], ctx: CliContext): number {
  const { values } = parseFlags(argv, { dir: { type: 'string' }, help: { type: 'boolean', short: 'h' } });
  if (values.help) {
    ctx.stdout(STATS_HELP);
    return 0;
  }
  const dir = recordingsDir(ctx.cwd, values.dir);
  const entries = listRecorded(dir);
  if (entries.length === 0) {
    ctx.stdout(`No recordings in ${displayPath(dir, ctx.cwd)}. Start with: shadow-upgrade record -- npm test\n`);
    return 0;
  }
  const rows = entries.map((entry) => [`${entry.pkg}@${entry.version}`, String(entry.calls), entry.calls === 0 ? '-' : `${Math.round((entry.replayable / entry.calls) * 100)}%`, String(entry.sessions)]);
  const header = ['package', 'calls', 'replayable', 'sessions'];
  const widths = header.map((title, i) => Math.max(title.length, ...rows.map((row) => (row[i] as string).length)));
  const format = (row: string[]) => row.map((cell, i) => (i === 0 ? cell.padEnd(widths[i] as number) : cell.padStart(widths[i] as number))).join('  ');
  ctx.stdout(`${[format(header), ...rows.map(format)].join('\n')}\n`);
  return 0;
}

export function cleanCommand(argv: string[], ctx: CliContext): number {
  const { values } = parseFlags(argv, { dir: { type: 'string' }, help: { type: 'boolean', short: 'h' } });
  if (values.help) {
    ctx.stdout(CLEAN_HELP);
    return 0;
  }
  const target = path.join(recordingsDir(ctx.cwd, values.dir), RECORDINGS_DIR);
  if (!fs.existsSync(target)) {
    ctx.stdout('Nothing to clean.\n');
    return 0;
  }
  fs.rmSync(target, { recursive: true, force: true });
  ctx.stdout(`Deleted ${displayPath(target, ctx.cwd)}\n`);
  return 0;
}
