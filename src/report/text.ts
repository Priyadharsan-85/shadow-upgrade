import type { Report, Verdict } from '../analyze';
import type { Severity } from '../diff/diff';

export interface TextOptions {
  color?: boolean;
  /** Most groups shown. */
  maxGroups?: number;
}

const ANSI = { red: 31, yellow: 33, green: 32, blue: 34, gray: 90, bold: 1 } as const;
type Style = keyof typeof ANSI;

export function shouldUseColor(stream: NodeJS.WriteStream = process.stdout, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '0') return true;
  return Boolean(stream.isTTY);
}

const VERDICT: Record<Verdict, { word: string; style: Style; text: string }> = {
  breaking: { word: 'BREAKING', style: 'red', text: 'This upgrade changes behaviour your app depends on.' },
  review: { word: 'REVIEW', style: 'yellow', text: 'Behaviour changes found. Review them before merging.' },
  safe: { word: 'SAFE', style: 'green', text: 'No behaviour changes found in the calls your app makes.' },
  unknown: { word: 'UNKNOWN', style: 'gray', text: 'No recorded call could be replayed on both versions.' },
};

const SEVERITY: Record<Severity, { mark: string; style: Style }> = {
  breaking: { mark: '✖', style: 'red' },
  changed: { mark: '▲', style: 'yellow' },
  info: { mark: 'ℹ', style: 'blue' },
};

/** How many reasons are listed before "and N more". */
export const MAX_REASONS = 5;

/** `    not replayed: 2 × blocked by the replay sandbox`, most common first. */
function reasonLines(report: Report): string[] {
  const reasons = report.reasons ?? [];
  const lines = reasons.slice(0, MAX_REASONS).map((entry) => `    ${entry.status === 'unstable' ? 'unstable' : 'not replayed'}: ${entry.calls} × ${entry.reason}`);
  if (reasons.length > MAX_REASONS) lines.push(`    …and ${reasons.length - MAX_REASONS} more reasons (--format json --calls lists every call)`);
  return lines;
}

/** A terminal-friendly rendering of the report. */
export function renderText(report: Report, options: TextOptions = {}): string {
  const paint = (style: Style, text: string) => (options.color ? `\u001b[${ANSI[style]}m${text}\u001b[0m` : text);
  const t = report.totals;
  const verdict = VERDICT[report.verdict];
  const lines = [
    `${paint('bold', 'shadow-upgrade')} · ${report.pkg} ${report.from.version} → ${report.to.version}`,
    `${paint(verdict.style, paint('bold', verdict.word))}  ${verdict.text}`,
    '',
    // Minor (info) differences are not changes: count them apart, and only when there are any.
    paint('gray', `  compared ${t.compared} · same ${t.same + t.noise} · changed ${t.changed}${t.minor > 0 ? ` · minor ${t.minor}` : ''} · unstable ${t.unstable} · not replayed ${t.skipped + t.unreachable}`),
    ...reasonLines(report).map((line) => paint('gray', line)),
    '',
  ];

  const max = options.maxGroups ?? 50;
  for (const group of report.groups.slice(0, max)) {
    const severity = SEVERITY[group.severity];
    lines.push(`  ${paint(severity.style, severity.mark)} ${paint('bold', group.label)}  ${paint(severity.style, group.severity)}  ${paint('gray', `(${group.calls} call${group.calls === 1 ? '' : 's'})`)}`);
    lines.push(`    ${group.summary}`);
    for (const related of group.related ?? []) {
      const line = related.line.length > 140 ? `${related.line.slice(0, 139)}…` : related.line;
      lines.push(paint('blue', `    changelog ${related.version}: ${line}`));
    }
    if (group.explanation) lines.push(paint('gray', `    model's guess: ${group.explanation}`));
    for (const site of group.callsites.slice(0, 3)) lines.push(paint('gray', `    at ${site.site}${site.calls > 1 ? ` (${site.calls}×)` : ''}`));
    const example = group.examples[0];
    if (example) {
      lines.push(paint('gray', `    e.g. ${example.call ?? `${group.label.replace(/\(\)$/, '')}(${example.args})`}`));
      lines.push(paint('gray', `      ${report.from.version} → ${example.before}`));
      lines.push(`      ${report.to.version} → ${example.after}`);
    }
    lines.push('');
  }
  if (report.groups.length > max) lines.push(paint('gray', `  …and ${report.groups.length - max} more`), '');
  for (const warning of report.warnings) lines.push(paint('yellow', `  ⚠ ${warning}`));
  return `${lines.join('\n').trimEnd()}\n`;
}
