/**
 * The upgrade study: runs `analyze` over a list of recorded upgrades and
 * summarises what was found, so results can be compared across many projects.
 *
 * Cases only point at recordings that already exist; the study never runs a
 * project's code itself. Replays run sandboxed, as in `check`.
 */
import path from 'node:path';
import { analyze, type AnalyzeOptions, type ReasonCount, type Report, type Totals, type Verdict } from './analyze';
import type { Source } from './replay/install';

export interface StudyCase {
  /** A short name for the table, e.g. "quickcart: easydate 2 → 3". Defaults to `pkg`. */
  name?: string;
  pkg: string;
  /** Recordings root (the folder that contains `recordings/`), relative to the cases file. */
  dir: string;
  /** The baseline: an npm version, or a local folder with `fromDir`. Defaults to the recorded version. */
  from?: string;
  fromDir?: string;
  /** The version to check: an npm version, or a local folder with `toDir`. */
  to?: string;
  toDir?: string;
}

export interface StudyRow {
  name: string;
  pkg: string;
  from?: string;
  to?: string;
  verdict?: Verdict;
  totals?: Totals;
  /** Labels of the changed or breaking groups, most severe first, each once. */
  changes: string[];
  /** Labels of the minor (`info`) differences, each once. */
  minor?: string[];
  /** Why calls were not compared, most common first (the report's `reasons`). */
  reasons?: ReasonCount[];
  durationMs?: number;
  /** Why the case could not be checked. */
  error?: string;
}

export interface StudyOptions {
  /** Folder that relative paths in the cases are resolved against. */
  base: string;
  /** Limit per replay process. */
  timeoutMs?: number;
  /** Where installed versions are kept between cases. */
  cacheDir?: string;
  /** `false` replays without the sandbox, on a Node that has none (see `analyze`). */
  sandbox?: boolean;
  /** Replaced in tests. */
  analyze?: (options: AnalyzeOptions) => Promise<Report>;
  /** Called before each case, e.g. to print progress. */
  onCase?: (item: StudyCase, index: number) => void;
}

/** Checks that a parsed cases file is a list of cases; returns a readable problem otherwise. */
export function validateCases(value: unknown): StudyCase[] {
  if (!Array.isArray(value)) throw new Error('The cases file must contain a JSON array of cases.');
  return value.map((item: unknown, i) => {
    const entry = item as Partial<StudyCase> | null;
    const where = `Case ${i + 1}`;
    if (typeof entry !== 'object' || entry === null) throw new Error(`${where} is not an object.`);
    if (typeof entry.pkg !== 'string' || entry.pkg === '') throw new Error(`${where} needs "pkg".`);
    if (typeof entry.dir !== 'string' || entry.dir === '') throw new Error(`${where} needs "dir", the folder with its recordings.`);
    if ((entry.to === undefined) === (entry.toDir === undefined)) throw new Error(`${where} needs exactly one of "to" and "toDir".`);
    if (entry.from !== undefined && entry.fromDir !== undefined) throw new Error(`${where} has both "from" and "fromDir".`);
    return entry as StudyCase;
  });
}

function source(spec: string | undefined, dir: string | undefined, base: string): Source | undefined {
  if (dir !== undefined) return { kind: 'dir', path: path.resolve(base, dir) };
  return spec !== undefined ? { kind: 'npm', spec } : undefined;
}

/** Runs every case one after another; a case that fails is reported, not thrown. */
export async function runStudy(cases: StudyCase[], options: StudyOptions): Promise<StudyRow[]> {
  const run = options.analyze ?? analyze;
  const rows: StudyRow[] = [];
  for (const [index, item] of cases.entries()) {
    options.onCase?.(item, index);
    const name = item.name ?? item.pkg;
    const to = source(item.to, item.toDir, options.base) as Source;
    const from = source(item.from, item.fromDir, options.base);
    try {
      const report = await run({
        pkg: item.pkg,
        dir: path.resolve(options.base, item.dir),
        to,
        ...(from ? { from } : {}),
        ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.sandbox === false ? { sandbox: false } : {}),
        ...(options.cacheDir ? { install: { cacheDir: options.cacheDir } } : {}),
      });
      rows.push({
        name,
        pkg: item.pkg,
        from: report.from.version,
        to: report.to.version,
        verdict: report.verdict,
        totals: report.totals,
        changes: unique(report.groups.filter((group) => group.severity !== 'info').map((group) => group.label)),
        minor: unique(report.groups.filter((group) => group.severity === 'info').map((group) => group.label)),
        ...(report.reasons ? { reasons: report.reasons } : {}),
        durationMs: report.durationMs,
      });
    } catch (error) {
      rows.push({ name, pkg: item.pkg, changes: [], error: ((error as Error).message ?? String(error)).split('\n')[0] ?? 'failed' });
    }
  }
  return rows;
}

const unique = (labels: string[]): string[] => [...new Set(labels)];

const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** A project the study tried but could not record (study-collect's problems). */
export interface NotRecorded {
  name: string;
  step: string;
  message: string;
}

const STEP_LABELS: Record<string, string> = {
  clone: 'could not be cloned',
  checkout: 'could not check out the commit',
  install: 'install failed',
  setup: 'setup failed',
  record: 'nothing recorded',
};

/**
 * A Markdown summary: one row per case, then totals across the study, why
 * calls were not compared, and the projects that could not be recorded.
 */
export function studyMarkdown(rows: StudyRow[], notRecorded: NotRecorded[] = []): string {
  const lines = [
    '| Case | Upgrade | Verdict | Compared | Changed | Minor | Unstable | Not replayed | Changes found |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
  ];
  for (const row of rows) {
    if (row.error !== undefined || !row.totals) {
      lines.push(`| ${cell(row.name)} | \`${cell(row.pkg)}\` | error | | | | | | ${cell(row.error ?? 'no result')} |`);
      continue;
    }
    const t = row.totals;
    const changes = row.changes.length > 0 ? row.changes.map((label) => `\`${cell(label)}\``).join(', ') : '—';
    lines.push(`| ${cell(row.name)} | \`${cell(row.pkg)}\` ${row.from} → ${row.to} | ${row.verdict} | ${t.compared} | ${t.changed} | ${t.minor} | ${t.unstable} | ${t.skipped + t.unreachable} | ${changes} |`);
  }
  const done = rows.filter((row) => row.totals);
  const sum = (key: keyof Totals) => done.reduce((total, row) => total + (row.totals?.[key] ?? 0), 0);
  const flagged = done.filter((row) => row.verdict === 'breaking' || row.verdict === 'review').length;
  lines.push(
    '',
    `${rows.length} upgrade${rows.length === 1 ? '' : 's'}, ${done.length} checked, ${flagged} with behaviour changes. ` +
      `${sum('compared')} calls compared, ${sum('changed')} changed, ${sum('minor')} with minor differences, ${sum('unstable')} unstable, ${sum('skipped') + sum('unreachable')} not replayed.`,
  );
  // Minor differences do not change the verdict, but stay visible.
  const withMinor = done.filter((row) => row.minor && row.minor.length > 0);
  if (withMinor.length > 0) {
    lines.push('', '### Minor differences', '', 'Differences reported as `info`, such as a property the new version adds. They do not make an upgrade unsafe.', '');
    for (const row of withMinor) lines.push(`- **${cell(row.name)}**: ${(row.minor ?? []).map((label) => `\`${cell(label)}\``).join(', ')}`);
  }
  // Why calls were not compared, per case: the first thing to look at when a column is large.
  const explained = done.filter((row) => row.reasons && row.reasons.length > 0);
  if (explained.length > 0) {
    lines.push('', '### Why calls were not compared', '');
    for (const row of explained) {
      lines.push(`- **${cell(row.name)}**`);
      for (const reason of (row.reasons ?? []).slice(0, 5)) {
        lines.push(`  - ${reason.status === 'unstable' ? 'unstable' : 'not replayed'} (${reason.calls}): ${cell(reason.reason)}`);
      }
    }
  }
  if (notRecorded.length > 0) {
    const tried = rows.length + notRecorded.length;
    lines.push('', '### Projects not recorded', '', `${notRecorded.length} of ${tried} projects tried could not be recorded, so they are not in the table:`, '');
    const byStep = new Map<string, NotRecorded[]>();
    for (const item of notRecorded) byStep.set(item.step, [...(byStep.get(item.step) ?? []), item]);
    for (const [step, items] of [...byStep].sort((a, b) => b[1].length - a[1].length)) {
      lines.push(`- **${STEP_LABELS[step] ?? step}** (${items.length})`);
      for (const item of items) lines.push(`  - ${cell(item.name)}: ${cell(item.message.length > 160 ? `${item.message.slice(0, 157)}…` : item.message)}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
