import { memberName, readChangelog, relatedLines, type Changelog, type RelatedLine } from './changelog';
import { compareSeverity, diffOutcomes, diffValues, maxSeverity, typeOf, type DiffEntry, type Severity } from './diff/diff';
import { inputValues, partitionNoise } from './diff/noise';
import { packageDir } from './pkg';
import { preview, previewArgs, previewChange, previewOutcome } from './preview';
import { loadRecordings, newerFormatWarning, recordedVersions } from './recordings';
import { describeSource, installPackage, type InstallOptions, type Source } from './replay/install';
import { recordKey, replay, sandboxSupported } from './replay/runner';
import type { CallRecord, Encoded, Outcome } from './types';

/** A problem the user can fix (missing recordings, bad arguments...). */
export class AnalyzeError extends Error {
  override name = 'AnalyzeError';
}

/**
 * Why this Node cannot replay safely, or undefined when it can. Replay runs
 * other code, so it needs Node's stable permission model (22.13+ / 23.5+);
 * recording works on Node 20.
 */
export function sandboxRequirement(nodeVersion: string = process.versions.node): string | undefined {
  if (sandboxSupported(nodeVersion)) return undefined;
  return `Node ${nodeVersion} cannot confine replayed code: the sandbox needs Node 22.13+ or 23.5+. Run checks on a newer Node (recording works on Node 20), or pass --no-sandbox to replay without the sandbox.`;
}

export type CallStatus =
  /** Same behaviour on both versions. */
  | 'same'
  /** Behaviour changed. */
  | 'changed'
  /** Only informational differences (new properties, internal state). */
  | 'minor'
  /** Only differences in timestamps or random ids. */
  | 'noise'
  /** The old version itself does not give a stable answer, so nothing can be concluded. */
  | 'unstable'
  /** Not replayed (callbacks, timeouts...). */
  | 'skipped'
  /** Not reached on the new version because an earlier call in its chain changed. */
  | 'unreachable';

export interface CallVerdict {
  key: string;
  record: CallRecord;
  label: string;
  status: CallStatus;
  reason?: string;
  diffs: DiffEntry[];
  baseline?: Outcome;
  candidate?: Outcome;
}

export interface ChangeExample {
  callsite?: string;
  args: string;
  /** The full call with arguments, following chains: `easydate(0).add(2).format()`. */
  call?: string;
  before: string;
  after: string;
}

export interface ChangeGroup {
  label: string;
  severity: Severity;
  summary: string;
  calls: number;
  callsites: Array<{ site: string; calls: number }>;
  examples: ChangeExample[];
  diffs: DiffEntry[];
  /** Lines of the new version's changelog that mention this function or value. */
  related?: RelatedLine[];
  /** A local model's guess at why it changed (only with --explain). Untrusted text. */
  explanation?: string;
}

export interface Totals {
  recorded: number;
  compared: number;
  same: number;
  changed: number;
  minor: number;
  noise: number;
  unstable: number;
  skipped: number;
  unreachable: number;
}

export type Verdict = 'safe' | 'review' | 'breaking' | 'unknown';

export interface Report {
  pkg: string;
  recordedVersion: string;
  from: { version: string; source: string };
  to: { version: string; source: string };
  verdict: Verdict;
  totals: Totals;
  groups: ChangeGroup[];
  warnings: string[];
  /**
   * What the package's own changelog says between the two versions, when it
   * ships one and changes were found. Read from the installed files only.
   */
  changelog?: Changelog;
  /** Why calls were not compared: each distinct reason with its count, most common first. */
  reasons?: ReasonCount[];
  generatedAt: string;
  durationMs: number;
}

/** One reason calls were not compared, e.g. "blocked by the replay sandbox", and how many. */
export interface ReasonCount {
  status: Extract<CallStatus, 'unstable' | 'skipped' | 'unreachable'>;
  reason: string;
  calls: number;
}

export interface AnalyzeOptions {
  pkg: string;
  /** Recordings root (the folder that contains `recordings/`). */
  dir: string;
  to: Source;
  /** Defaults to the recorded version from npm. */
  from?: Source;
  /** Which recorded version to use when several exist. */
  recordedVersion?: string;
  install?: InstallOptions;
  /** Limit per replay process. */
  timeoutMs?: number;
  /** Replay under Node's permission model (default: true). */
  sandbox?: boolean;
  floatTolerance?: number;
  /** Examples kept per change group. */
  maxExamples?: number;
  now?: number;
}

const COMPARED: ReadonlySet<CallStatus> = new Set(['same', 'changed', 'minor', 'noise']);

/** "Used to <past>; now <present>." */
const OUTCOME_PAST: Record<Outcome['kind'], string> = {
  return: 'return a value',
  throw: 'throw an error',
  handle: 'return a library object',
  skipped: 'be skipped',
};
const OUTCOME_PRESENT: Record<Outcome['kind'], string> = {
  return: 'returns a value',
  throw: 'throws an error',
  handle: 'returns a library object',
  skipped: 'is skipped',
};

/** Readable name of a call, following chains: `easydate().add().format()`. */
export function makeLabeler(records: readonly CallRecord[]): (record: CallRecord) => string {
  const byKey = new Map(records.map((record) => [recordKey(record), record]));
  const memo = new Map<string, string>();
  const label = (record: CallRecord, depth: number): string => {
    const key = recordKey(record);
    const cached = memo.get(key);
    if (cached) return cached;
    let text: string;
    if (record.target.kind === 'export') {
      const base = record.target.path.length > 0 ? `${record.target.module}.${record.target.path.join('.')}` : record.target.module;
      text = record.read ? base : record.construct ? `new ${base}()` : `${base}()`;
    } else {
      const parent = byKey.get(recordKey({ session: record.session, id: record.target.parent }));
      const parentLabel = parent && depth < 4 ? label(parent, depth + 1) : '…';
      const member = record.target.path.length > 0 ? `.${record.target.path.join('.')}` : '';
      text = record.read ? `${parentLabel}${member}` : record.construct ? `new (${parentLabel}${member})()` : `${parentLabel}${member}()`;
    }
    memo.set(key, text);
    return text;
  };
  return (record) => label(record, 0);
}

/** The call as code, with arguments at every step of a chain: `easydate(0).add(2).format()`. */
export function makeCallRenderer(records: readonly CallRecord[], maxLength = 160): (record: CallRecord) => string {
  const byKey = new Map(records.map((record) => [recordKey(record), record]));
  const render = (record: CallRecord, depth: number): string => {
    const args = record.read ? '' : `(${previewArgs(record.args, 60)})`;
    if (record.target.kind === 'export') {
      const base = record.target.path.length > 0 ? `${record.target.module}.${record.target.path.join('.')}` : record.target.module;
      return `${record.construct ? 'new ' : ''}${base}${args}`;
    }
    const parent = byKey.get(recordKey({ session: record.session, id: record.target.parent }));
    const parentText = parent && depth < 4 ? render(parent, depth + 1) : '…';
    const member = record.target.path.length > 0 ? `.${record.target.path.join('.')}` : '';
    return record.construct ? `new (${parentText}${member})${args}` : `${parentText}${member}${args}`;
  };
  return (record) => {
    const text = render(record, 0);
    return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
  };
}

/** One sentence describing a difference. `subject` names the whole result: a return value, or a value that was read. */
export function describeDiff(entry: DiffEntry, subject = 'The return value'): string {
  const where = entry.path === '$' ? subject : entry.path === '$error' ? 'The error' : `\`${entry.path}\``;
  switch (entry.kind) {
    case 'outcome':
      return `Used to ${OUTCOME_PAST[entry.before as Outcome['kind']] ?? entry.before}; now ${OUTCOME_PRESENT[entry.after as Outcome['kind']] ?? entry.after}.`;
    case 'type':
      return `${where} changed type: ${typeOf(entry.before)} → ${typeOf(entry.after)} (${preview(entry.before, 30)} → ${preview(entry.after, 30)}).`;
    case 'removed':
      return `${where} is no longer present (was ${preview(entry.before, 40)}).`;
    case 'added':
      return `${where} is new (${preview(entry.after, 40)}).`;
    case 'changed': {
      const [before, after] = previewChange(entry.before, entry.after, 40);
      return `${where} changed: ${before} → ${after}.`;
    }
    case 'callback': {
      const args = entry.after !== null && typeof entry.after === 'object' && entry.after.$t === 'array' ? entry.after.v : [];
      // Name the first argument that differs from the closest recorded call, so a reader can
      // tell whether the callback uses it (`raw` in a token whose `text` is the same).
      const differences = entry.before && entry.after ? diffValues(entry.before, entry.after) : [];
      const first = differences[0];
      if (first) {
        const detail = describeDiff({ ...first, path: first.path.replace(/^\$/, 'args') }, 'The arguments');
        const more = differences.length > 1 ? ` (${differences.length - 1} more difference${differences.length === 2 ? '' : 's'} in the arguments)` : '';
        return `The new version calls the callback with other arguments than the old version did. ${detail.replace(/\.$/, '')}${more}.`;
      }
      return `The new version calls the callback with (${previewArgs(args, 60)}), which the old version never did.`;
    }
  }
}

const normalizePath = (path: string): string => path.replace(/\[\d+\]/g, '[*]');

function significant(entries: DiffEntry[], now: number, inputs: ReadonlySet<string>): DiffEntry[] {
  return partitionNoise(entries, { now, inputs }).real.filter((entry) => entry.severity !== 'info');
}

/** The encoded values an outcome carries: a return value, a thrown error, or a handle's snapshot. */
function outcomeValues(outcome: Outcome): Encoded[] {
  switch (outcome.kind) {
    case 'return':
      return [outcome.value];
    case 'throw':
      return [outcome.error];
    case 'handle':
      return outcome.snapshot === undefined ? [] : [outcome.snapshot];
    default:
      return [];
  }
}

interface Replays {
  baselineA: Map<string, Outcome>;
  baselineB: Map<string, Outcome>;
  candidate: Map<string, Outcome>;
}

/** Decides what happened to one recorded call. */
export function classify(record: CallRecord, replays: Replays, label: string, options: { now: number; floatTolerance?: number }): CallVerdict {
  const key = recordKey(record);
  const verdict = (status: CallStatus, reason?: string, extra: Partial<CallVerdict> = {}): CallVerdict => ({
    key,
    record,
    label,
    status,
    ...(reason ? { reason } : {}),
    diffs: [],
    ...extra,
  });

  if (!record.replayable) return verdict('skipped', record.reason ?? 'not replayable');
  // Values the app passed in are data: they never count as "the current time".
  const inputs = inputValues(record.args);
  // When comparing old with new, so are values the old version gives that were also in the
  // result recorded earlier: reproduced at a different moment, they cannot be the clock
  // (e.g. tomorrow's date computed from an argument). Not used for the stability checks,
  // where a recorded `now()` must stay noise.
  const known = inputValues([...record.args, ...outcomeValues(record.outcome)]);
  const a = replays.baselineA.get(key);
  const b = replays.baselineB.get(key);
  const c = replays.candidate.get(key);
  if (!a || !b) return verdict('skipped', 'replay did not finish');
  if (a.kind === 'skipped') return verdict('skipped', a.reason);
  if (b.kind === 'skipped' || significant(diffOutcomes(a, b), options.now, inputs).length > 0) {
    return verdict('unstable', 'gives a different result on every run (time, randomness or shared state)', { baseline: a });
  }
  if (record.exact && record.outcome.kind !== 'skipped' && significant(diffOutcomes(record.outcome, a), options.now, inputs).length > 0) {
    return verdict('unstable', 'the recorded result could not be reproduced on the old version (it depends on setup the replay cannot see)', { baseline: a });
  }
  if (!c) return verdict('skipped', 'replay did not finish', { baseline: a });
  // The old version answered every question from the recording; the new one asked a callback
  // something else. That is a change in how the library uses the app's code.
  if (c.kind === 'skipped' && c.asked) {
    const asked: DiffEntry = {
      path: `$callback[${c.asked.callback}]`,
      kind: 'callback',
      severity: 'changed',
      ...(c.asked.closest ? { before: { $t: 'array', v: c.asked.closest } as Encoded } : {}),
      after: { $t: 'array', v: c.asked.args },
    };
    return verdict('changed', undefined, { diffs: [asked], baseline: a, candidate: c });
  }
  if (c.kind === 'skipped') return verdict('unreachable', c.reason, { baseline: a, candidate: c });

  const { real, noise } = partitionNoise(diffOutcomes(a, c, { floatTolerance: options.floatTolerance }), { now: options.now, inputs: known });
  if (real.length === 0) return verdict(noise.length > 0 ? 'noise' : 'same', undefined, { baseline: a, candidate: c });
  const severity = maxSeverity(real);
  return verdict(severity === 'info' ? 'minor' : 'changed', undefined, { diffs: real, baseline: a, candidate: c });
}

/** Groups changed calls by function and by the kind of difference. */
export function groupChanges(verdicts: readonly CallVerdict[], maxExamples = 3, renderCall?: (record: CallRecord) => string): ChangeGroup[] {
  const groups = new Map<string, { verdicts: CallVerdict[]; severity: Severity }>();
  for (const verdict of verdicts) {
    if (verdict.status !== 'changed' && verdict.status !== 'minor') continue;
    const signature = [...new Set(verdict.diffs.slice(0, 5).map((d) => `${normalizePath(d.path)}:${d.kind}`))].sort().join(',');
    const id = `${verdict.label}|${signature}`;
    const severity = maxSeverity(verdict.diffs) ?? 'info';
    const group = groups.get(id);
    if (!group) groups.set(id, { verdicts: [verdict], severity });
    else {
      group.verdicts.push(verdict);
      if (compareSeverity(severity, group.severity) > 0) group.severity = severity;
    }
  }

  const result: ChangeGroup[] = [];
  for (const { verdicts: members, severity } of groups.values()) {
    const first = members[0] as CallVerdict;
    const ordered = [...first.diffs].sort((x, y) => compareSeverity(y.severity, x.severity));
    const top = ordered[0] as DiffEntry;
    const extra = first.diffs.length - 1;
    const summary = `${describeDiff(top, first.record.read ? 'The value' : undefined)}${extra > 0 ? ` (+${extra} more difference${extra === 1 ? '' : 's'})` : ''}`;

    const sites = new Map<string, number>();
    for (const member of members) {
      const site = member.record.callsite ?? 'unknown location';
      sites.set(site, (sites.get(site) ?? 0) + 1);
    }
    result.push({
      label: first.label,
      severity,
      summary,
      calls: members.length,
      callsites: [...sites].map(([site, calls]) => ({ site, calls })).sort((x, y) => y.calls - x.calls || x.site.localeCompare(y.site)),
      examples: members.slice(0, maxExamples).map((member) => ({
        ...(member.record.callsite ? { callsite: member.record.callsite } : {}),
        args: previewArgs(member.record.args, 100),
        ...(renderCall ? { call: renderCall(member.record) } : {}),
        before: previewOutcome(member.baseline as Outcome, 100),
        after: previewOutcome(member.candidate as Outcome, 100),
      })),
      diffs: ordered.slice(0, 10),
    });
  }
  return result.sort((x, y) => compareSeverity(y.severity, x.severity) || y.calls - x.calls || x.label.localeCompare(y.label));
}

export function totalsOf(verdicts: readonly CallVerdict[]): Totals {
  const totals: Totals = { recorded: verdicts.length, compared: 0, same: 0, changed: 0, minor: 0, noise: 0, unstable: 0, skipped: 0, unreachable: 0 };
  for (const verdict of verdicts) {
    totals[verdict.status]++;
    if (COMPARED.has(verdict.status)) totals.compared++;
  }
  return totals;
}

/** Groups the calls that were not compared by status and reason, most common first. */
export function reasonsOf(verdicts: readonly CallVerdict[]): ReasonCount[] {
  const counts = new Map<string, ReasonCount>();
  for (const verdict of verdicts) {
    if (verdict.status !== 'unstable' && verdict.status !== 'skipped' && verdict.status !== 'unreachable') continue;
    const reason = verdict.reason ?? 'no reason given';
    const key = `${verdict.status}\0${reason}`;
    const entry = counts.get(key) ?? { status: verdict.status, reason, calls: 0 };
    entry.calls++;
    counts.set(key, entry);
  }
  return [...counts.values()].sort((a, b) => b.calls - a.calls || a.status.localeCompare(b.status) || a.reason.localeCompare(b.reason));
}

export function verdictOf(groups: readonly ChangeGroup[], totals: Totals): Verdict {
  if (groups.some((group) => group.severity === 'breaking')) return 'breaking';
  if (groups.some((group) => group.severity === 'changed')) return 'review';
  return totals.compared === 0 ? 'unknown' : 'safe';
}

/** Records → replay old twice and new once → classify → group. */
export async function analyze(options: AnalyzeOptions): Promise<Report & { verdicts: CallVerdict[] }> {
  // Replay runs other code: refuse to do it unconfined unless asked to explicitly.
  const unconfined = options.sandbox === false ? undefined : sandboxRequirement();
  if (unconfined) throw new AnalyzeError(unconfined);
  const started = Date.now();
  const now = options.now ?? Date.now();
  const loaded = loadRecordings(options.dir, options.pkg, options.recordedVersion);
  if (!loaded) {
    const versions = options.recordedVersion ? recordedVersions(options.dir, options.pkg) : [];
    if (versions.length > 0) {
      throw new AnalyzeError(`No recordings of "${options.pkg}" ${options.recordedVersion}. Recorded versions: ${versions.join(', ')}. Pass one of them to --recorded.`);
    }
    throw new AnalyzeError(`No recordings found for "${options.pkg}" in ${options.dir}. Record some first: shadow-upgrade record -- <your command>`);
  }
  const warnings: string[] = [];
  if (loaded.malformed > 0) warnings.push(`${loaded.malformed} recording line(s) could not be read and were ignored.`);
  const newer = newerFormatWarning(loaded.newer);
  if (newer && loaded.records.length === 0) throw new AnalyzeError(newer);
  if (newer) warnings.push(newer);

  const fromSource: Source = options.from ?? { kind: 'npm', spec: loaded.version };
  const [fromInstall, toInstall] = await Promise.all([installPackage(options.pkg, fromSource, options.install), installPackage(options.pkg, options.to, options.install)]);
  if (fromInstall.version !== loaded.version) {
    warnings.push(`Calls were recorded with ${loaded.version} but the baseline is ${fromInstall.version}; results that differ from the recording are reported as unstable.`);
  }
  if (fromInstall.version === toInstall.version && options.from === undefined) {
    warnings.push(`The target version (${toInstall.version}) is the same as the recorded version.`);
  }

  const firstMeta = loaded.metas.values().next().value;
  const redaction = firstMeta?.redaction ?? { enabled: true, extraKeys: [] };
  const byZone = new Map<string, CallRecord[]>();
  for (const record of loaded.records) {
    const zone = loaded.metas.get(record.session)?.timeZone ?? '';
    const list = byZone.get(zone);
    if (list) list.push(record);
    else byZone.set(zone, [record]);
  }

  const replays: Replays = { baselineA: new Map(), baselineB: new Map(), candidate: new Map() };
  for (const [zone, records] of byZone) {
    const common = { records, timeZone: zone || undefined, redaction, timeoutMs: options.timeoutMs, sandbox: options.sandbox };
    const [a, b, c] = await Promise.all([
      replay({ ...common, installDir: fromInstall.dir }),
      replay({ ...common, installDir: fromInstall.dir }),
      replay({ ...common, installDir: toInstall.dir }),
    ]);
    for (const [run, target, name] of [
      [a, replays.baselineA, fromInstall.version],
      [b, replays.baselineB, fromInstall.version],
      [c, replays.candidate, toInstall.version],
    ] as const) {
      for (const [key, outcome] of run.outcomes) target.set(key, outcome);
      if (run.timedOut) warnings.push(`Replay on ${name} timed out; unfinished calls are reported as skipped.`);
    }
  }

  const label = makeLabeler(loaded.records);
  const verdicts = loaded.records.map((record) => classify(record, replays, label(record), { now, floatTolerance: options.floatTolerance }));
  const groups = groupChanges(verdicts, options.maxExamples, makeCallRenderer(loaded.records));
  const totals = totalsOf(verdicts);
  const reasons = reasonsOf(verdicts);
  const changelog = groups.length > 0 ? readChangelog(packageDir(toInstall.dir, options.pkg), fromInstall.version, toInstall.version) : undefined;
  for (const group of groups) {
    const name = memberName(group.label, options.pkg);
    const related = name ? relatedLines(changelog, [name]) : [];
    if (related.length > 0) group.related = related;
  }
  return {
    pkg: options.pkg,
    recordedVersion: loaded.version,
    from: { version: fromInstall.version, source: describeSource(fromSource) },
    to: { version: toInstall.version, source: describeSource(options.to) },
    verdict: verdictOf(groups, totals),
    totals,
    groups,
    warnings: [...new Set(warnings)],
    ...(changelog ? { changelog } : {}),
    ...(reasons.length > 0 ? { reasons } : {}),
    generatedAt: new Date(now).toISOString(),
    durationMs: Date.now() - started,
    verdicts,
  };
}
