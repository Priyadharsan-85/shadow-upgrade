/**
 * shadow-upgrade: record how an app uses its dependencies, replay those
 * calls on a new version, and report what behaves differently.
 *
 * Most people use the CLI (`shadow-upgrade record`, `shadow-upgrade check`).
 * This module exposes the same building blocks for custom tooling.
 */
export { analyze, AnalyzeError, classify, groupChanges, makeLabeler, totalsOf, verdictOf } from './analyze';
export type { AnalyzeOptions, CallStatus, CallVerdict, ChangeExample, ChangeGroup, ReasonCount, Report, Totals, Verdict } from './analyze';
export type { Changelog, ChangelogEntry, RelatedLine } from './changelog';
export { detectDependencyChanges, diffDependencies, directDependencyVersions } from './deps';
export type { DependencyChange, DetectOptions } from './deps';
export { diffOutcomes, diffValues } from './diff/diff';
export type { DiffEntry, DiffKind, DiffOptions, Severity } from './diff/diff';
export { isNoise, partitionNoise } from './diff/noise';
export { createRedactor } from './redact';
export type { RedactorOptions } from './redact';
export { Recorder } from './recorder/wrap';
export type { RecorderOptions } from './recorder/wrap';
export { RecordingStore } from './recorder/store';
export { listRecorded, listSessions, loadRecordings, parsePackageSpec, RECORDING_FORMAT } from './recordings';
export type { LoadedRecordings, RecordedSession, RecordedVersion } from './recordings';
export { installPackage } from './replay/install';
export type { Installed, InstallOptions, Source } from './replay/install';
export { replay } from './replay/runner';
export type { ReplayOptions, ReplayRun } from './replay/runner';
export { renderJson, renderMarkdown, renderText, REPORT_SCHEMA_VERSION } from './report';
export type { JsonOptions, MarkdownOptions, TextOptions } from './report';
export { decode, encode } from './serialize';
export { compareVersions } from './versions';
export type { CallbackInvocation, CallbackLog, CallRecord, Encoded, Outcome, SessionMeta, Tagged, Target } from './types';
