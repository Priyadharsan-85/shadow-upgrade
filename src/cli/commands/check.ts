import { explainReport } from '../../explain';
import { changeAnnotations, workflowCommand } from '../annotations';
import { analyze } from '../../analyze';
import { fitMarkdown, renderJson, renderMarkdown, renderText } from '../../report';
import { EXPLAIN_FLAGS, EXPLAIN_HELP, parseFailOn, parseFlags, parseFormat, parsePositiveInt, parseExplain, recordingsDir, shouldFail, sourceFromFlags, unknownReason, unverifiedWarning, UsageError, writeFile, type CliContext } from '../context';

export const CHECK_HELP = `Usage: shadow-upgrade check <package> --to <version> [options]

Replays the recorded calls of <package> on the recorded version and on the
target version, and reports every call that behaves differently.

Options:
      --to <version>        Target version (anything npm accepts: 3.0.0, ^3, latest)
      --to-dir <folder>     Target package from a local folder instead
      --from <version>      Baseline version (default: the recorded version)
      --from-dir <folder>   Baseline package from a local folder instead
      --recorded <version>  Which recorded version to use if there are several
      --dir <folder>        Recordings folder (default: .shadow)
      --format <format>     text, markdown or json (default: text)
      --output <file>       Write the report to a file (a text summary is still printed)
      --json-output <file>  Also write the JSON report to a file, whatever --format is
      --calls               Include every call in JSON output, with what it
                            returned or threw on each version
      --fail-on <level>     Exit with code 1 on "breaking" (default), "changed" or "never".
                            "changed" also fails when nothing could be verified
      --timeout <seconds>   Limit per replay process (default: 120)
      --cache-dir <folder>  Where package sandboxes are kept
      --no-sandbox          Let replayed code write files and start processes
                            (only for libraries that need it; see SECURITY.md)
${EXPLAIN_HELP}
Examples:
  shadow-upgrade check dayjs --to 2.0.0
  shadow-upgrade check easydate --to-dir ../easydate --format markdown --output report.md
`;

/** The flags `checkCommand` accepts; every one is described in its help. */
export const CHECK_FLAGS = {
  to: { type: 'string' },
  'to-dir': { type: 'string' },
  from: { type: 'string' },
  'from-dir': { type: 'string' },
  recorded: { type: 'string' },
  dir: { type: 'string' },
  format: { type: 'string' },
  output: { type: 'string' },
  'json-output': { type: 'string' },
  calls: { type: 'boolean' },
  'fail-on': { type: 'string' },
  timeout: { type: 'string' },
  'cache-dir': { type: 'string' },
  'no-sandbox': { type: 'boolean' },
  ...EXPLAIN_FLAGS,
  help: { type: 'boolean', short: 'h' },
} as const;

export async function checkCommand(argv: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseFlags(argv, CHECK_FLAGS);
  if (values.help) {
    ctx.stdout(CHECK_HELP);
    return 0;
  }
  const pkg = positionals[0];
  if (!pkg) throw new UsageError('Which package? e.g.: shadow-upgrade check dayjs --to 2.0.0');
  if (positionals.length > 1) throw new UsageError(`Unexpected argument "${positionals[1]}"`);
  const to = sourceFromFlags('to', values.to, values['to-dir'], ctx.cwd);
  if (!to) throw new UsageError('Which version should I compare against? Pass --to <version> or --to-dir <folder>.');
  const from = sourceFromFlags('from', values.from, values['from-dir'], ctx.cwd);
  const format = parseFormat(values.format, 'text');
  const failOn = parseFailOn(values['fail-on']);
  const timeout = parsePositiveInt('timeout', values.timeout);
  const explain = parseExplain(values, ctx.env);

  ctx.stderr(`shadow-upgrade: replaying recorded ${pkg} calls…\n`);
  const report = await analyze({
    pkg,
    dir: recordingsDir(ctx.cwd, values.dir),
    to,
    ...(from ? { from } : {}),
    ...(values.recorded ? { recordedVersion: values.recorded } : {}),
    ...(values['cache-dir'] ? { install: { cacheDir: recordingsDir(ctx.cwd, values['cache-dir']) } } : {}),
    ...(values['no-sandbox'] ? { sandbox: false } : {}),
    ...(timeout ? { timeoutMs: timeout * 1000 } : {}),
  });

  if (explain) {
    ctx.stderr('shadow-upgrade: asking the local model to explain the changes…\n');
    await explainReport(report, explain);
  }
  const text = renderText(report, { color: ctx.color });
  const rendered = format === 'json' ? renderJson(report, { includeCalls: values.calls }) : format === 'markdown' ? fitMarkdown((options) => renderMarkdown(report, options), 'Run `shadow-upgrade check` with `--format text` or `--format json` for the full report.') : renderText(report);
  if (values.output) {
    const file = writeFile(ctx.cwd, values.output, rendered);
    ctx.stdout(text);
    ctx.stderr(`shadow-upgrade: report written to ${file}\n`);
  } else {
    ctx.stdout(format === 'text' ? text : rendered);
  }
  if (values['json-output']) {
    const json = format === 'json' ? rendered : renderJson(report, { includeCalls: values.calls });
    const file = writeFile(ctx.cwd, values['json-output'], json);
    ctx.stderr(`shadow-upgrade: JSON report written to ${file}\n`);
  }
  // In GitHub Actions, link each change to the lines of the app that make the call.
  if (ctx.env.GITHUB_ACTIONS === 'true') for (const annotation of changeAnnotations([report])) ctx.stderr(workflowCommand(annotation));
  if (report.verdict === 'unknown') ctx.stderr(unverifiedWarning(`${pkg} ${report.from.version} → ${report.to.version}`, unknownReason(report), ctx.env));
  return shouldFail(report.verdict, failOn) ? 1 : 0;
}
