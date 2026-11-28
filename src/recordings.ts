import fs from 'node:fs';
import path from 'node:path';
import { RECORDINGS_DIR } from './recorder/store';
import type { CallRecord, SessionMeta } from './types';

export interface RecordedVersion {
  pkg: string;
  version: string;
  dir: string;
  sessions: number;
  calls: number;
  replayable: number;
}

export interface LoadedRecordings {
  pkg: string;
  version: string;
  records: CallRecord[];
  metas: Map<string, SessionMeta>;
  /** Lines that could not be parsed (e.g. a process killed mid-write). */
  malformed: number;
}

function readLines(file: string): string[] {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '');
}

function parseRecords(file: string): { records: CallRecord[]; malformed: number } {
  const records: CallRecord[] = [];
  let malformed = 0;
  for (const line of readLines(file)) {
    try {
      const record = JSON.parse(line) as CallRecord;
      if (record && record.v === 1 && typeof record.id === 'number' && typeof record.session === 'string') records.push(record);
      else malformed++;
    } catch {
      malformed++;
    }
  }
  return { records, malformed };
}

/** Splits `@scope+name@1.2.3` into its package name and version. */
export function parseVersionFolder(folder: string): { pkg: string; version: string } | undefined {
  const at = folder.lastIndexOf('@');
  if (at <= 0) return undefined;
  const version = folder.slice(at + 1);
  const pkg = folder.slice(0, at).replace('+', '/');
  return version ? { pkg, version } : undefined;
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
    for (const file of files) {
      for (const record of parseRecords(path.join(dir, file)).records) {
        calls++;
        if (record.replayable) replayable++;
      }
    }
    result.push({ ...parsed, dir, sessions: files.length, calls, replayable });
  }
  return result.sort((a, b) => a.pkg.localeCompare(b.pkg) || a.version.localeCompare(b.version, undefined, { numeric: true }));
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
  let malformed = 0;
  for (const file of fs.readdirSync(chosen.dir).sort()) {
    const full = path.join(chosen.dir, file);
    if (file.endsWith('.jsonl')) {
      const parsed = parseRecords(full);
      records.push(...parsed.records);
      malformed += parsed.malformed;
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
  return { pkg, version: chosen.version, records, metas, malformed };
}

export function recordedVersions(root: string, pkg: string): string[] {
  return listRecorded(root)
    .filter((entry) => entry.pkg === pkg)
    .map((entry) => entry.version);
}
