import fs from 'node:fs';
import path from 'node:path';
import { displayPath } from '../../callsite';
import { RECORDINGS_DIR } from '../../recorder/store';
import { listRecorded, listSessions, matchesSpec, parsePackageSpec } from '../../recordings';
import { parseFlags, recordingsDir, UsageError, type CliContext } from '../context';

export const STATS_HELP = `Usage: shadow-upgrade stats [<package>[@<version>]] [options]

Lists the recorded packages, versions and number of calls. With a package,
lists only its versions.

Options:
      --dir <folder>   Recordings folder (default: .shadow)
      --json           Print the list as JSON, for scripts
  -h, --help           Show this help
`;

export const CLEAN_HELP = `Usage: shadow-upgrade clean [<package>[@<version>]] [options]

Deletes recordings in the folder (default: .shadow): all of them, every
version of one package, or one version.

Options:
      --dir <folder>   Recordings folder (default: .shadow)
      --keep-latest    Keep the newest recorded version of each package
      --older-than <days>
                       Delete only sessions recorded more than <days> ago
      --dry-run        List what would be deleted, and delete nothing
  -h, --help           Show this help

Examples:
  shadow-upgrade clean
  shadow-upgrade clean dayjs
  shadow-upgrade clean @scope/name@1.0.0
  shadow-upgrade clean --keep-latest --dry-run
  shadow-upgrade clean --older-than 30
`;
/** The flags `statsCommand` accepts; every one is described in its help. */
export const STATS_FLAGS = { dir: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } as const;

/** The flags `cleanCommand` accepts; every one is described in its help. */
export const CLEAN_FLAGS = {
  dir: { type: 'string' },
  'keep-latest': { type: 'boolean' },
  'older-than': { type: 'string' },
  'dry-run': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

export function statsCommand(argv: string[], ctx: CliContext): number {
  const { values, positionals } = parseFlags(argv, STATS_FLAGS);
  if (values.help) {
    ctx.stdout(STATS_HELP);
    return 0;
  }
  if (positionals.length > 1) throw new UsageError('stats takes at most one package, e.g.: shadow-upgrade stats dayjs');
  const dir = recordingsDir(ctx.cwd, values.dir);
  const spec = positionals[0] === undefined ? undefined : parsePackageSpec(positionals[0]);
  const entries = listRecorded(dir).filter((entry) => !spec || matchesSpec(entry, spec));
  if (values.json) {
    const rows = entries.map(({ pkg, version, calls, replayable, sessions, newer, lastRecordedAt }) => ({
      pkg,
      version,
      calls,
      replayable,
      sessions,
      ...(lastRecordedAt === undefined ? {} : { lastRecordedAt: new Date(lastRecordedAt).toISOString() }),
      ...(newer > 0 ? { newer } : {}),
    }));
    ctx.stdout(`${JSON.stringify(rows, null, 2)}\n`);
    return 0;
  }
  if (entries.length === 0) {
    ctx.stdout(
      spec
        ? `No recordings of ${positionals[0]} in ${displayPath(dir, ctx.cwd)}.\n`
        : `No recordings in ${displayPath(dir, ctx.cwd)}. Start with: shadow-upgrade record -- npm test\n`,
    );
    return 0;
  }
  const rows = entries.map((entry) => [
    `${entry.pkg}@${entry.version}`,
    String(entry.calls),
    entry.calls === 0 ? '-' : `${Math.round((entry.replayable / entry.calls) * 100)}%`,
    String(entry.sessions),
    entry.lastRecordedAt === undefined ? '-' : new Date(entry.lastRecordedAt).toISOString().slice(0, 10),
  ]);
  const header = ['package', 'calls', 'replayable', 'sessions', 'last recorded'];
  const widths = header.map((title, i) => Math.max(title.length, ...rows.map((row) => (row[i] as string).length)));
  const format = (row: string[]) => row.map((cell, i) => (i === 0 ? cell.padEnd(widths[i] as number) : cell.padStart(widths[i] as number))).join('  ');
  ctx.stdout(`${[format(header), ...rows.map(format)].join('\n')}\n`);
  const newer = entries.reduce((sum, entry) => sum + entry.newer, 0);
  if (newer > 0) {
    ctx.stdout(`\n${newer} record(s) use a newer recording format and are not counted. Upgrade shadow-upgrade to read them.\n`);
  }
  return 0;
}

export function cleanCommand(argv: string[], ctx: CliContext): number {
  const { values, positionals } = parseFlags(argv, CLEAN_FLAGS);
  if (values.help) {
    ctx.stdout(CLEAN_HELP);
    return 0;
  }
  if (positionals.length > 1) throw new UsageError('clean takes at most one package, e.g.: shadow-upgrade clean dayjs');
  const dir = recordingsDir(ctx.cwd, values.dir);
  const dryRun = values['dry-run'] === true;
  const verb = dryRun ? 'Would delete' : 'Deleted';

  if (values['older-than'] !== undefined) {
    if (values['keep-latest']) throw new UsageError('Use --older-than or --keep-latest, not both');
    const days = Number(values['older-than']);
    if (!Number.isFinite(days) || days < 0) throw new UsageError(`--older-than must be a number of days (got "${values['older-than']}")`);
    const before = (ctx.now ?? Date.now()) - days * 86_400_000;
    const spec = positionals[0] === undefined ? undefined : parsePackageSpec(positionals[0]);
    const old = listSessions(dir).filter((session) => session.startedAt < before && (!spec || matchesSpec(session, spec)));
    if (old.length === 0) {
      ctx.stdout(`No sessions older than ${days} day${days === 1 ? '' : 's'} to clean.\n`);
      return 0;
    }
    for (const session of old) {
      if (!dryRun) for (const file of session.files) fs.rmSync(file, { force: true });
      ctx.stdout(`${verb} ${session.pkg}@${session.version} session ${session.session} (${session.calls} call${session.calls === 1 ? '' : 's'}, ${new Date(session.startedAt).toISOString().slice(0, 10)})\n`);
    }
    if (!dryRun) removeEmptyVersionFolders(dir);
    return 0;
  }

  if (positionals[0] === undefined && !values['keep-latest']) {
    const target = path.join(dir, RECORDINGS_DIR);
    if (!fs.existsSync(target)) {
      ctx.stdout('Nothing to clean.\n');
      return 0;
    }
    if (!dryRun) fs.rmSync(target, { recursive: true, force: true });
    ctx.stdout(`${verb} ${displayPath(target, ctx.cwd)}\n`);
    return 0;
  }

  const spec = positionals[0] === undefined ? undefined : parsePackageSpec(positionals[0]);
  let matching = listRecorded(dir).filter((entry) => !spec || matchesSpec(entry, spec));
  if (values['keep-latest']) {
    // listRecorded sorts each package's versions in semver order, so the last one is the newest.
    const newest = new Map(matching.map((entry) => [entry.pkg, entry.version]));
    matching = matching.filter((entry) => newest.get(entry.pkg) !== entry.version);
  }
  if (matching.length === 0) {
    ctx.stdout(positionals[0] === undefined ? 'Nothing to clean.\n' : `No recordings of ${positionals[0]} to clean.\n`);
    return 0;
  }
  for (const entry of matching) {
    if (!dryRun) fs.rmSync(entry.dir, { recursive: true, force: true });
    ctx.stdout(`${verb} ${entry.pkg}@${entry.version} (${entry.calls} call${entry.calls === 1 ? '' : 's'})\n`);
  }
  return 0;
}

/** Removes version folders left without any session. */
function removeEmptyVersionFolders(dir: string): void {
  for (const entry of listRecorded(dir)) {
    if (fs.readdirSync(entry.dir).length === 0) fs.rmdirSync(entry.dir);
  }
}
