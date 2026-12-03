import { makeCallRenderer, type CallVerdict, type Report } from '../analyze';
import { toolVersion } from '../version';

/**
 * Version of the JSON report's shape. It changes only when a field is removed,
 * renamed or changes meaning; new fields can appear in any release.
 */
export const REPORT_SCHEMA_VERSION = 1;

export interface JsonOptions {
  /**
   * Include every individual call: its status, the call as text, and what it
   * did on the old version (`before`) and the new one (`after`).
   */
  includeCalls?: boolean;
}

/**
 * Machine-readable report, documented in docs/json-report.md. Starts with
 * `schemaVersion` and the shadow-upgrade version that wrote it.
 */
export function renderJson(report: Report & { verdicts?: CallVerdict[] }, options: JsonOptions = {}): string {
  const { verdicts, ...rest } = report;
  const summary = { schemaVersion: REPORT_SCHEMA_VERSION, tool: { name: 'shadow-upgrade', version: toolVersion() }, ...rest };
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
