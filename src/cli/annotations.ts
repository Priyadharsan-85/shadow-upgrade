import type { Report } from '../analyze';

/** GitHub shows at most 10 annotations of each kind per step; keep the most important ones. */
export const MAX_ANNOTATIONS = 10;
/** Call sites annotated per change. */
const SITES_PER_CHANGE = 3;

/** Escapes a workflow command's message: `%`, CR and LF. */
export function escapeData(text: string): string {
  return text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/** Escapes a workflow command's property value: also `:` and `,`. */
export function escapeProperty(text: string): string {
  return escapeData(text).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

export interface Annotation {
  level: 'error' | 'warning' | 'notice';
  message: string;
  title?: string;
  file?: string;
  line?: number;
}

/** One GitHub Actions workflow command, e.g. `::warning file=a.js,line=5,title=…::message`. */
export function workflowCommand(annotation: Annotation): string {
  const properties = [
    annotation.file !== undefined ? `file=${escapeProperty(annotation.file)}` : undefined,
    annotation.line !== undefined ? `line=${annotation.line}` : undefined,
    annotation.title !== undefined ? `title=${escapeProperty(annotation.title)}` : undefined,
  ].filter((property): property is string => property !== undefined);
  return `::${annotation.level}${properties.length > 0 ? ` ${properties.join(',')}` : ''}::${escapeData(annotation.message)}\n`;
}

/** `src/invoice.js:5` → file and line; undefined for anything else. */
function parseSite(site: string): { file: string; line: number } | undefined {
  const match = /^(.+):(\d+)$/.exec(site);
  return match ? { file: match[1] as string, line: Number(match[2]) } : undefined;
}

/**
 * Annotations for the call sites of each change in the reports, breaking
 * changes first (reports keep groups sorted by severity), at most
 * `MAX_ANNOTATIONS` in all.
 */
export function changeAnnotations(reports: readonly Report[], limit = MAX_ANNOTATIONS): Annotation[] {
  const annotations: Annotation[] = [];
  const groups = reports
    .flatMap((report) => report.groups.filter((group) => group.severity !== 'info').map((group) => ({ report, group })))
    .sort((a, b) => Number(b.group.severity === 'breaking') - Number(a.group.severity === 'breaking'));
  for (const { report, group } of groups) {
    for (const callsite of group.callsites.slice(0, SITES_PER_CHANGE)) {
      if (annotations.length >= limit) return annotations;
      const site = parseSite(callsite.site);
      if (!site) continue;
      annotations.push({
        level: group.severity === 'breaking' ? 'error' : 'warning',
        title: `Shadow Upgrade: ${group.label} (${report.pkg} ${report.from.version} → ${report.to.version})`,
        message: group.summary,
        ...site,
      });
    }
  }
  return annotations;
}
