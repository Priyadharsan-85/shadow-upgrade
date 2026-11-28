import type { CallVerdict, Report } from '../analyze';

export interface JsonOptions {
  /** Include the verdict of every individual call. */
  includeCalls?: boolean;
}

/** Machine-readable report. Stable field names; new fields may be added. */
export function renderJson(report: Report & { verdicts?: CallVerdict[] }, options: JsonOptions = {}): string {
  const { verdicts, ...summary } = report;
  const output = options.includeCalls && verdicts
    ? {
        ...summary,
        calls: verdicts.map((verdict) => ({
          id: verdict.key,
          label: verdict.label,
          status: verdict.status,
          ...(verdict.reason ? { reason: verdict.reason } : {}),
          ...(verdict.record.callsite ? { callsite: verdict.record.callsite } : {}),
          diffs: verdict.diffs,
        })),
      }
    : summary;
  return `${JSON.stringify(output, null, 2)}\n`;
}
