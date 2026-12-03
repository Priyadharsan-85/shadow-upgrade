import fs from 'node:fs';
import path from 'node:path';
import { RECORDINGS_DIR } from './recorder/store';
import { RECORDING_FORMAT, type CallRecord, type SessionMeta } from './types';
import { compareVersions } from './versions';

export interface RecordedVersion {
  pkg: string;
  version: string;
  dir: string;
  sessions: number;
  calls: number;
  replayable: number;
  /** Records in a newer recording format, not counted in `calls`. */
  newer: number;
  /** When the most recent session started, in epoch milliseconds (see `RecordedSession.startedAt`). */
  lastRecordedAt?: number;
}

export interface LoadedRecordings {
  pkg: string;
  version: string;
  records: CallRecord[];
  metas: Map<string, SessionMeta>;
  /** Lines that could not be parsed (e.g. a process killed mid-write). */
  malformed: number;
  /**
   * Records written in a newer recording format than this version reads, by
   * format version (`{ 2: 14 }`). They are left out of `records`.
   */
  newer: Record<number, number>;
}

export { RECORDING_FORMAT };

function readLines(file: string): string[] {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
}

interface ParsedFile {
  records: CallRecord[];
  malformed: number;
  newer: Record<number, number>;
}

function parseRecords(file: string): ParsedFile {
  const records: CallRecord[] = [];
  const newer: Record<number, number> = {};
  let malformed = 0;
  for (const line of readLines(file)) {
    let record: CallRecord;
    try {
      record = JSON.parse(line) as CallRecord;
    } catch {
      malformed++;
      continue;
    }
    const format = (record as { v?: unknown } | null)?.v;
    if (typeof format === 'number' && Number.isInteger(format) && format > RECORDING_FORMAT) {
      newer[format] = (newer[format] ?? 0) + 1;
    } else if (record && record.v === RECORDING_FORMAT && typeof record.id === 'number' && typeof record.session === 'string') {
      records.push(record);
    } else {
      malformed++;
    }
  }
  return { records, malformed, newer };
}

/** Splits `@scope+name@1.2.3` into its package name and version. */
export function parseVersionFolder(folder: string): { pkg: string; version: string } | undefined {
  const at = folder.lastIndexOf('@');
  if (at <= 0) return undefined;
  const version = folder.slice(at + 1);
  const pkg = folder.slice(0, at).replace('+', '/');
  return version ? { pkg, version } : undefined;
}

/**
 * Splits what a user typed to name recordings: `dayjs`, `dayjs@1.11.0`,
 * `@scope/name` or `@scope/name@1.0.0`.
 */
export function parsePackageSpec(spec: string): { pkg: string; version?: string } {
  const at = spec.indexOf('@', spec.startsWith('@') ? 1 : 0);
  if (at <= 0) return { pkg: spec };
  const version = spec.slice(at + 1);
  return version ? { pkg: spec.slice(0, at), version } : { pkg: spec.slice(0, at) };
}

/** Whether a recorded version is named by a spec from `parsePackageSpec`. */
export function matchesSpec(entry: { pkg: string; version: string }, spec: { pkg: string; version?: string }): boolean {
  return entry.pkg === spec.pkg && (spec.version === undefined || entry.version === spec.version);
}

/** `startedAt` from a session's metadata, else its records file's modification time. */
function sessionStart(dir: string, session: string): number {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, `${session}.meta.json`), 'utf8')) as Partial<SessionMeta>;
    if (typeof meta.startedAt === 'number' && Number.isFinite(meta.startedAt)) return meta.startedAt;
  } catch {
    // no metadata, or unreadable: use the file time
  }
  return fs.statSync(path.join(dir, `${session}.jsonl`)).mtimeMs;
}

/** Lists every recorded package version under a recordings root. */
export function listRecorded(root: string): RecordedVersion[] {
  const base = path.join(root, RECORDINGS_DIR);
  if (!fs.existsSync(base)) return [];
  const result: RecordedVersion[] = [];
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const parsed = parseVersionFolder(entry.name);
    if (!parsed) continue;
    const dir = path.join(base, entry.name);
    const files = fs.readdirSync(dir).filter((file) => file.endsWith('.jsonl'));
    let calls = 0;
    let replayable = 0;
    let newer = 0;
    let lastRecordedAt: number | undefined;
    for (const file of files) {
      const startedAt = sessionStart(dir, file.slice(0, -'.jsonl'.length));
      if (lastRecordedAt === undefined || startedAt > lastRecordedAt) lastRecordedAt = startedAt;
      const parsedFile = parseRecords(path.join(dir, file));
      for (const record of parsedFile.records) {
        calls++;
        if (record.replayable) replayable++;
      }
      for (const count of Object.values(parsedFile.newer)) newer += count;
    }
    result.push({ ...parsed, dir, sessions: files.length, calls, replayable, newer, ...(lastRecordedAt === undefined ? {} : { lastRecordedAt }) });
  }
  return result.sort((a, b) => a.pkg.localeCompare(b.pkg) || compareVersions(a.version, b.version));
}

/** One recorded process for one package version: its records and metadata files. */
export interface RecordedSession {
  pkg: string;
  version: string;
  session: string;
  /** The `.jsonl` and `.meta.json` files of the session that exist. */
  files: string[];
  /** When the session started: `startedAt` from its metadata, else the records file's modification time. */
  startedAt: number;
  calls: number;
}

/** Lists every recording session under a recordings root, oldest first. */
export function listSessions(root: string): RecordedSession[] {
  const sessions: RecordedSession[] = [];
  for (const entry of listRecorded(root)) {
    for (const file of fs.readdirSync(entry.dir).filter((name) => name.endsWith('.jsonl'))) {
      const session = file.slice(0, -'.jsonl'.length);
      const records = path.join(entry.dir, file);
      const meta = path.join(entry.dir, `${session}.meta.json`);
      const files = [records, ...(fs.existsSync(meta) ? [meta] : [])];
      const startedAt = sessionStart(entry.dir, session);
      sessions.push({ pkg: entry.pkg, version: entry.version, session, files, startedAt, calls: parseRecords(records).records.length });
    }
  }
  return sessions.sort((a, b) => a.startedAt - b.startedAt);
}

/**
 * Loads the recordings of one package. Without `version`, the version with
 * the most recorded calls is used.
 */
export function loadRecordings(root: string, pkg: string, version?: string): LoadedRecordings | undefined {
  const candidates = listRecorded(root).filter((entry) => entry.pkg === pkg && (!version || entry.version === version));
  if (candidates.length === 0) return undefined;
  const chosen = candidates.reduce((best, entry) => (entry.calls > best.calls ? entry : best));

  const records: CallRecord[] = [];
  const metas = new Map<string, SessionMeta>();
  const newer: Record<number, number> = {};
  let malformed = 0;
  for (const file of fs.readdirSync(chosen.dir).sort()) {
    const full = path.join(chosen.dir, file);
    if (file.endsWith('.jsonl')) {
      const parsed = parseRecords(full);
      records.push(...parsed.records);
      malformed += parsed.malformed;
      for (const [format, count] of Object.entries(parsed.newer)) newer[Number(format)] = (newer[Number(format)] ?? 0) + count;
    } else if (file.endsWith('.meta.json')) {
      try {
        const meta = JSON.parse(fs.readFileSync(full, 'utf8')) as SessionMeta;
        metas.set(meta.session, meta);
      } catch {
        malformed++;
      }
    }
  }
  // Ids grow in call order within a session, so parents always come before the calls that use them.
  records.sort((a, b) => (a.session === b.session ? a.id - b.id : a.session < b.session ? -1 : 1));
  return { pkg, version: chosen.version, records, metas, malformed, newer };
}

/**
 * "14 records use recording format v2, which ..." for records this version
 * cannot read, or undefined when there are none.
 */
export function newerFormatWarning(newer: Record<number, number>): string | undefined {
  const formats = Object.keys(newer)
    .map(Number)
    .sort((a, b) => a - b);
  if (formats.length === 0) return undefined;
  const count = formats.reduce((sum, format) => sum + (newer[format] ?? 0), 0);
  const names = formats.map((format) => `v${format}`).join(', ');
  return `${count} record(s) use recording format ${names}, which this version of shadow-upgrade (format v${RECORDING_FORMAT}) does not read; they were ignored. Upgrade shadow-upgrade to check them.`;
}

export function recordedVersions(root: string, pkg: string): string[] {
  return listRecorded(root)
    .filter((entry) => entry.pkg === pkg)
    .map((entry) => entry.version);
}
