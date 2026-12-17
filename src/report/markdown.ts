import type { ChangeGroup, Report, Verdict } from '../analyze';
import type { Severity } from '../diff/diff';
import { toolVersion } from '../version';

/** Hidden marker so CI can find and update its previous comment. */
export const COMMENT_MARKER = '<!-- shadow-upgrade-report -->';

export const PROJECT_URL = 'https://github.com/Priyadharsan-85/shadow-upgrade';
/** The issue form for telling how a check went on a real project, wrong results above all. */
export const FEEDBACK_URL = `${PROJECT_URL}/issues/new?template=tried-it.yml`;

const HEADLINE: Record<Verdict, string> = {
  breaking: '🔴 **This upgrade changes behaviour your app depends on.**',
  review: '🟡 **Behaviour changes found. Please review them before merging.**',
  safe: '🟢 **No behaviour changes found in the calls your app makes.**',
  unknown: '⚪ **Nothing could be compared.** No recorded call could be replayed on both versions.',
};

const ICON: Record<Severity, string> = { breaking: '🔴', changed: '🟡', info: '🔵' };

export interface MarkdownOptions {
  /** Most groups shown in full. */
  maxGroups?: number;
  /** Most callsites listed per group. */
  maxCallsites?: number;
  /** Heading level of the title (default 3). */
  headingLevel?: number;
  /** Leave out the collapsed sections: minor differences, the changelog range and the reasons. */
  compact?: boolean;
}

/** GitHub rejects comments longer than 65,536 characters; stay a little below. */
export const COMMENT_LIMIT = 65_000;

/**
 * A GitHub Actions job summary may hold 1 MiB. Characters are counted, not
 * bytes, so stay well below for reports with non-ASCII text.
 */
export const SUMMARY_LIMIT = 900_000;

/** From full detail to the least, tried in order until the report fits. */
export const DETAIL_LEVELS: readonly MarkdownOptions[] = [{}, { maxGroups: 10 }, { maxGroups: 5, compact: true }, { maxGroups: 2, compact: true }, { maxGroups: 0, compact: true }];

/**
 * Renders a report so it fits in a comment: at each detail level in turn, then
 * with `summary` if given, then cut at a line. A shortened report starts with
 * a note saying so and where the full one is (`fullReport`).
 */
export function fitMarkdown(render: (options: MarkdownOptions) => string, fullReport: string, summary?: () => string, limit = COMMENT_LIMIT): string {
  const full = render(DETAIL_LEVELS[0] ?? {});
  if (full.length <= limit) return full;
  const note = `> ✂️ Shortened to fit a pull request comment. ${fullReport}\n\n`;
  const withNote = (text: string): string => text.replace(`${COMMENT_MARKER}\n`, `${COMMENT_MARKER}\n${note}`);
  const candidates = [...DETAIL_LEVELS.slice(1).map((options) => () => render(options)), ...(summary ? [summary] : [])];
  let last = full;
  for (const candidate of candidates) {
    last = withNote(candidate());
    if (last.length <= limit) return last;
  }
  // Still too long (hundreds of upgrades): keep whole lines up to the limit.
  const kept: string[] = [];
  let length = 0;
  for (const line of last.split('\n')) {
    if (length + line.length + 1 > limit) break;
    kept.push(line);
    length += line.length + 1;
  }
  return `${kept.join('\n')}\n`;
}

const code = (text: string): string => `\`${text.replace(/`/g, "'")}\``;
const plural = (n: number, word: string): string => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const callName = (label: string): string => label.replace(/\(\)$/, '');
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * Changelog text comes from the package's authors. It is only ever shown as
 * code, so links, images, HTML and @mentions in it are not rendered. The
 * fence is longer than any run of backticks in the text, so it cannot close early.
 */
export function inlineCode(text: string): string {
  const flat = text.replace(/\s+/g, ' ');
  const longest = Math.max(0, ...(flat.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = '`'.repeat(longest + 1);
  // A space on each side keeps a leading or trailing backtick inside the span.
  return longest > 0 ? `${ticks} ${flat} ${ticks}` : `${ticks}${flat}${ticks}`;
}

/**
 * Why calls were not compared, collapsed. A reason can quote recorded data
 * (a function name, an error message), so it is shown as code.
 */
function renderReasons(report: Report): string[] {
  const reasons = report.reasons ?? [];
  if (reasons.length === 0) return [];
  const calls = reasons.reduce((total, entry) => total + entry.calls, 0);
  return [
    `<details><summary>Why ${plural(calls, 'call')} ${calls === 1 ? 'was' : 'were'} not compared</summary>`,
    '',
    ...reasons.slice(0, 10).map((entry) => `- ${entry.status === 'unstable' ? 'Unstable' : 'Not replayed'} (${entry.calls}): ${inlineCode(entry.reason)}`),
    ...(reasons.length > 10 ? [`- _…and ${reasons.length - 10} more reasons._`] : []),
    '',
    `See [troubleshooting](${PROJECT_URL}/blob/main/docs/troubleshooting.md) for what each reason means.`,
    '',
    '</details>',
    '',
  ];
}

function fenced(text: string): string[] {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(4, longest + 1));
  return [`${fence}text`, text, fence];
}

function renderChangelog(report: Report): string[] {
  const changelog = report.changelog;
  if (!changelog) return [];
  const text = changelog.entries.map((entry) => `${entry.version}\n${entry.text}`).join('\n\n');
  const lines = text.split('\n');
  const shown = clip(lines.slice(0, 80).join('\n'), 6000) + (lines.length > 80 ? '\n…' : '');
  return [`<details><summary>What ${changelog.file} says from ${report.from.version} to ${report.to.version}</summary>`, '', ...fenced(shown), '', '</details>', ''];
}

function renderGroup(group: ChangeGroup, report: Report, options: Required<MarkdownOptions>, index: number): string[] {
  const h = '#'.repeat(Math.min(options.headingLevel + 1, 6));
  const lines = [`${h} ${index}. ${ICON[group.severity]} ${code(group.label)} · ${group.severity}`, '', group.summary, ''];
  lines.push(`- **Calls affected:** ${group.calls.toLocaleString('en-US')}`);
  const sites = group.callsites.slice(0, options.maxCallsites).map((site) => `${code(site.site)} (${site.calls})`);
  const hidden = group.callsites.length - options.maxCallsites;
  lines.push(`- **Where:** ${sites.join(', ')}${hidden > 0 ? `, and ${plural(hidden, 'more place')}` : ''}`);
  if (group.related && group.related.length > 0) {
    lines.push('- **The changelog says:**');
    for (const related of group.related) lines.push(`  - ${related.version}: ${inlineCode(clip(related.line, 200))}`);
  }
  // Model output is shaped by changelog text, so it is untrusted too: shown as code only.
  if (group.explanation) lines.push(`- **A local model's guess (may be wrong):** ${inlineCode(group.explanation)}`);
  if (group.examples.length > 0) {
    lines.push('', `<details><summary>${group.examples.length === 1 ? 'Example' : 'Examples'}</summary>`, '', '````text');
    for (const example of group.examples) {
      lines.push(example.call ?? `${callName(group.label)}(${example.args})`);
      lines.push(`  ${report.from.version}: ${example.before}`);
      lines.push(`  ${report.to.version}: ${example.after}`);
      if (example.callsite) lines.push(`  at ${example.callsite}`);
      lines.push('');
    }
    lines[lines.length - 1] = '````';
    lines.push('', '</details>');
  }
  lines.push('');
  return lines;
}

/** A pull request comment describing the report. */
export function renderMarkdown(report: Report, options: MarkdownOptions = {}): string {
  const resolved: Required<MarkdownOptions> = { maxGroups: 20, maxCallsites: 5, headingLevel: 3, compact: false, ...options };
  const h = '#'.repeat(resolved.headingLevel);
  const t = report.totals;
  const lines: string[] = [
    COMMENT_MARKER,
    `${h} Shadow Upgrade: ${code(report.pkg)} ${report.from.version} → ${report.to.version}`,
    '',
    HEADLINE[report.verdict],
    '',
    // Minor (info) differences are not changes: their own column, only when there are any.
    `| Calls compared | Same | Changed |${t.minor > 0 ? ' Minor |' : ''} Unstable | Not replayed |`,
    `| ---: | ---: | ---: |${t.minor > 0 ? ' ---: |' : ''} ---: | ---: |`,
    `| ${t.compared} | ${t.same + t.noise} | ${t.changed} |${t.minor > 0 ? ` ${t.minor} |` : ''} ${t.unstable} | ${t.skipped + t.unreachable} |`,
    '',
  ];

  const important = report.groups.filter((group) => group.severity !== 'info');
  const minor = report.groups.filter((group) => group.severity === 'info');
  important.slice(0, resolved.maxGroups).forEach((group, i) => lines.push(...renderGroup(group, report, resolved, i + 1)));
  if (important.length > resolved.maxGroups) {
    lines.push(`_…and ${plural(important.length - resolved.maxGroups, 'more change')}. Run \`shadow-upgrade check\` locally for the full list._`, '');
  }
  if (minor.length > 0 && !resolved.compact) {
    lines.push(`<details><summary>${plural(minor.length, 'minor difference')} (new properties, internal state)</summary>`, '');
    for (const group of minor) lines.push(`- ${code(group.label)}: ${group.summary}`);
    lines.push('', '</details>', '');
  }
  if (!resolved.compact) {
    lines.push(...renderChangelog(report));
    lines.push(...renderReasons(report));
  }
  if (report.warnings.length > 0) {
    lines.push(...report.warnings.map((warning) => `> ⚠️ ${warning}`), '');
  }
  lines.push(
    `<sub>Replayed ${plural(t.recorded, 'recorded call')} (recorded on ${report.recordedVersion}) in ${(report.durationMs / 1000).toFixed(1)}s · Unstable calls give different results on every run and are not counted as changes · [shadow-upgrade](${PROJECT_URL}) ${toolVersion()} · [Wrong result? Tell us](${FEEDBACK_URL})</sub>`,
  );
  return `${lines.join('\n')}\n`;
}
