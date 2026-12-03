import { explainReport } from '../../explain';
import { changeAnnotations, workflowCommand } from '../annotations';
import { analyze, type AnalyzeOptions, type Report } from '../../analyze';
import { detectDependencyChanges, type DependencyChange } from '../../deps';
import { listRecorded } from '../../recordings';
import { COMMENT_LIMIT, COMMENT_MARKER, fitMarkdown, inlineCode, PROJECT_URL, REPORT_SCHEMA_VERSION, renderJson, renderMarkdown, renderText, SUMMARY_LIMIT, type MarkdownOptions } from '../../report';
import { EXPLAIN_FLAGS, EXPLAIN_HELP, parseFailOn, parseFlags, parseFormat, parsePositiveInt, parseExplain, recordingsDir, shouldFail, unknownReason, unverifiedWarning, UsageError, writeFile, type CliContext } from '../context';
import { toolVersion } from '../../version';

export const REVIEW_HELP = `Usage: shadow-upgrade review --base <revision> [options]

Finds the dependencies upgraded since <revision> (from package.json and
package-lock.json, pnpm-lock.yaml or yarn.lock, including workspace packages)
and checks every one that has recordings. Built for CI on Dependabot and
Renovate pull requests.

Options:
      --base <revision>     Revision before the upgrade, e.g. origin/main
      --head <revision>     Revision after the upgrade (default: working tree)
      --dir <folder>        Recordings folder (default: .shadow)
      --format <format>     markdown (default), text or json
      --output <file>       Write the report to a file
      --json-output <file>  Also write the JSON report to a file, whatever --format is
      --summary-output <file>
                            Also write the Markdown report sized for a GitHub Actions
                            job summary (1 MiB) rather than a comment
      --fail-on <level>     Exit with code 1 on "breaking" (default), "changed" or "never".
                            "changed" also fails when an upgrade could not be verified
      --timeout <seconds>   Limit per replay process (default: 120)
      --cache-dir <folder>  Where package sandboxes are kept
      --no-sandbox          Let replayed code write files and start processes
                            (only for libraries that need it; see SECURITY.md)
${EXPLAIN_HELP}`;

interface Checked {
  change: DependencyChange;
  report?: Report;
  error?: string;
}

/**
 * ` (in packages/web, packages/api)` for an upgrade found in workspace
 * packages. Folder names come from the pull request, so Markdown shows them as code.
 */
function where(change: DependencyChange, markdown = false): string {
  const folders = change.workspaces?.filter((folder) => folder !== '.') ?? [];
  return folders.length === 0 ? '' : ` (in ${folders.map((folder) => (markdown ? inlineCode(folder) : folder)).join(', ')})`;
}

/** One line per upgrade: the last resort when even the shortest full report is too long for a comment. */
function summaryMarkdown(checked: Checked[], unrecorded: DependencyChange[]): string {
  const lines = [COMMENT_MARKER, '## Shadow Upgrade', ''];
  for (const item of checked) {
    const subject = `\`${item.change.name}\` ${item.change.from} → ${item.change.to}`;
    if (!item.report) lines.push(`- ${subject}: ⚠️ could not be checked`);
    else lines.push(`- ${subject}: **${item.report.verdict}**, ${item.report.groups.length} change group${item.report.groups.length === 1 ? '' : 's'}`);
  }
  if (unrecorded.length > 0) lines.push('', `${unrecorded.length} more upgraded dependenc${unrecorded.length === 1 ? 'y has' : 'ies have'} no recordings.`);
  return `${lines.join('\n')}\n`;
}

function combineMarkdown(checked: Checked[], unrecorded: DependencyChange[], options: MarkdownOptions = {}): string {
  const lines = [COMMENT_MARKER, '## Shadow Upgrade', ''];
  if (checked.length === 0) {
    lines.push('No upgraded dependency has recordings, so nothing was replayed.', '');
  }
  for (const item of checked) {
    if (item.report) {
      lines.push(renderMarkdown(item.report, options).replace(`${COMMENT_MARKER}\n`, '').trimEnd(), '', '---', '');
    } else {
      lines.push(`### \`${item.change.name}\` ${item.change.from} → ${item.change.to}`, '', `⚠️ Could not check this upgrade: ${item.error}`, '', '---', '');
    }
  }
  if (unrecorded.length > 0) {
    lines.push(
      `<details><summary>${unrecorded.length} upgraded dependenc${unrecorded.length === 1 ? 'y has' : 'ies have'} no recordings</summary>`,
      '',
      ...unrecorded.map((change) => `- \`${change.name}\` ${change.from} → ${change.to}${where(change, true)}`),
      '',
      `Record them with \`shadow-upgrade record -- <your test command>\`. See [the docs](${PROJECT_URL}#recording).`,
      '',
      '</details>',
      '',
    );
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

export interface ReviewDependencies {
  /** Checks one upgrade. Tests replace it so they do not install versions from npm. */
  analyze: (options: AnalyzeOptions) => Promise<Report>;
}

/** The flags `reviewCommand` accepts; every one is described in its help. */
export const REVIEW_FLAGS = {
  base: { type: 'string' },
  head: { type: 'string' },
  dir: { type: 'string' },
  format: { type: 'string' },
  output: { type: 'string' },
  'json-output': { type: 'string' },
  'summary-output': { type: 'string' },
  'fail-on': { type: 'string' },
  timeout: { type: 'string' },
  'cache-dir': { type: 'string' },
  'no-sandbox': { type: 'boolean' },
  ...EXPLAIN_FLAGS,
  help: { type: 'boolean', short: 'h' },
} as const;

export async function reviewCommand(argv: string[], ctx: CliContext, deps: ReviewDependencies = { analyze }): Promise<number> {
  const { values } = parseFlags(argv, REVIEW_FLAGS);
  if (values.help) {
    ctx.stdout(REVIEW_HELP);
    return 0;
  }
  if (!values.base) throw new UsageError('Pass the revision before the upgrade, e.g. --base origin/main');
  const format = parseFormat(values.format, 'markdown');
  const failOn = parseFailOn(values['fail-on']);
  const timeout = parsePositiveInt('timeout', values.timeout);
  const explain = parseExplain(values, ctx.env);
  const dir = recordingsDir(ctx.cwd, values.dir);

  const changes = detectDependencyChanges({ base: values.base, ...(values.head ? { head: values.head } : {}), cwd: ctx.cwd });
  const recorded = listRecorded(dir);
  const recordedNames = new Set(recorded.map((entry) => entry.pkg));
  const relevant = changes.filter((change) => recordedNames.has(change.name));
  const unrecorded = changes.filter((change) => !recordedNames.has(change.name));
  ctx.stderr(`shadow-upgrade: ${changes.length} upgraded dependenc${changes.length === 1 ? 'y' : 'ies'}, ${relevant.length} with recordings\n`);

  const checked: Checked[] = [];
  for (const change of relevant) {
    ctx.stderr(`shadow-upgrade: checking ${change.name} ${change.from} → ${change.to}${where(change)}…\n`);
    const versions = recorded.filter((entry) => entry.pkg === change.name).map((entry) => entry.version);
    try {
      const report = await deps.analyze({
        pkg: change.name,
        dir,
        to: { kind: 'npm', spec: change.to },
        ...(versions.includes(change.from) ? { recordedVersion: change.from } : {}),
        ...(values['cache-dir'] ? { install: { cacheDir: recordingsDir(ctx.cwd, values['cache-dir']) } } : {}),
        ...(values['no-sandbox'] ? { sandbox: false } : {}),
        ...(timeout ? { timeoutMs: timeout * 1000 } : {}),
      });
      if (explain) await explainReport(report, explain);
      checked.push({ change, report });
    } catch (error) {
      checked.push({ change, error: (error as Error).message.split('\n')[0] ?? String(error) });
    }
  }

  const reports = checked.flatMap((item) => (item.report ? [item.report] : []));
  let rendered: string;
  const markdown = (limit: number, fullReport: string) =>
    fitMarkdown(
      (options) => combineMarkdown(checked, unrecorded, options),
      fullReport,
      () => summaryMarkdown(checked, unrecorded),
      limit,
    );
  if (format === 'markdown') {
    rendered = markdown(
      COMMENT_LIMIT,
      values['summary-output']
        ? 'The full report is in the job summary of this workflow run.'
        : 'For the full report, run `shadow-upgrade review` locally, or read the `json-report` output of the GitHub Action.',
    );
  } else if (format === 'json') rendered = renderReviewJson(changes, unrecorded, checked);
  else rendered = reports.map((report) => renderText(report, { color: ctx.color })).join('\n') || 'No upgraded dependency has recordings.\n';

  if (values.output) {
    const file = writeFile(ctx.cwd, values.output, rendered);
    ctx.stderr(`shadow-upgrade: report written to ${file}\n`);
  } else {
    ctx.stdout(rendered);
  }
  if (values['summary-output']) {
    const summary = markdown(SUMMARY_LIMIT, 'Even the job summary has a size limit; run `shadow-upgrade review` locally for the full report.');
    const file = writeFile(ctx.cwd, values['summary-output'], summary);
    ctx.stderr(`shadow-upgrade: job summary written to ${file}\n`);
  }
  if (values['json-output']) {
    const json = format === 'json' ? rendered : renderReviewJson(changes, unrecorded, checked);
    const file = writeFile(ctx.cwd, values['json-output'], json);
    ctx.stderr(`shadow-upgrade: JSON report written to ${file}\n`);
  }
  // In GitHub Actions, link each change to the lines of the app that make the call.
  if (ctx.env.GITHUB_ACTIONS === 'true') for (const annotation of changeAnnotations(reports)) ctx.stderr(workflowCommand(annotation));
  for (const item of checked) {
    const subject = `${item.change.name} ${item.change.from} → ${item.change.to}`;
    if (item.error !== undefined) ctx.stderr(unverifiedWarning(subject, `the check failed (${item.error})`, ctx.env));
    else if (item.report?.verdict === 'unknown') ctx.stderr(unverifiedWarning(subject, unknownReason(item.report), ctx.env));
  }
  // A check that failed to run is as unverified as an "unknown" verdict.
  const failed = checked.some((item) => shouldFail(item.report?.verdict ?? 'unknown', failOn));
  return failed ? 1 : 0;
}

/** `review --format json`: documented in docs/json-report.md. */
function renderReviewJson(changes: DependencyChange[], unrecorded: DependencyChange[], checked: Checked[]): string {
  const results = checked.map((item) => (item.report ? JSON.parse(renderJson(item.report)) : { ...item.change, error: item.error }));
  const output = { schemaVersion: REPORT_SCHEMA_VERSION, tool: { name: 'shadow-upgrade', version: toolVersion() }, changes, unrecorded, results };
  return `${JSON.stringify(output, null, 2)}\n`;
}
