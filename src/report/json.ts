import { makeCallRenderer, type CallVerdict, type Report } from '../analyze';

export interface JsonOptions {
  /**
   * Include every individual call: its status, the call as text, and what it
   * did on the old version (`before`) and the new one (`after`).
   */
  includeCalls?: boolean;
}

/** Machine-readable report. Stable field names; new fields may be added. */
export function renderJson(report: Report & { verdicts?: CallVerdict[] }, options: JsonOptions = {}): string {
  const { verdicts, ...summary } = report;
  let output: object = summary;
  if (options.includeCalls && verdicts) {
    const renderCall = makeCallRenderer(verdicts.map((verdict) => verdict.record));
    output = {
      ...summary,
      calls: verdicts.map((verdict) => ({
        id: verdict.key,
        label: verdict.label,
        call: renderCall(verdict.record),
        status: verdict.status,
        ...(verdict.reason ? { reason: verdict.reason } : {}),
        ...(verdict.record.callsite ? { callsite: verdict.record.callsite } : {}),
        ...(verdict.baseline ? { before: verdict.baseline } : {}),
        ...(verdict.candidate ? { after: verdict.candidate } : {}),
        diffs: verdict.diffs,
      })),
    };
  }
  return `${JSON.stringify(output, null, 2)}\n`;
}
