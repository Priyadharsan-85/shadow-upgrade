import fs from 'node:fs';
import path from 'node:path';
import { safePackageName } from '../pkg';
import type { CallRecord, SessionMeta } from '../types';

export const RECORDINGS_DIR = 'recordings';

/** Folder that holds all sessions recorded for one package version. */
export function versionDir(root: string, pkg: string, version: string): string {
  return path.join(root, RECORDINGS_DIR, `${safePackageName(pkg)}@${version}`);
}

export function newSessionId(): string {
  return `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Buffers records in memory and appends them as JSON lines.
 * One file per package version per process, so concurrent processes never share a file.
 */
export class RecordingStore {
  private readonly buffers = new Map<string, string[]>();
  private readonly metaWritten = new Set<string>();
  /** Folders that could not be written; their records are dropped. */
  private readonly failed = new Set<string>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    readonly root: string,
    readonly session: string,
    private readonly flushEvery = 200,
  ) {}

  add(record: CallRecord): void {
    const file = this.fileFor(record.pkg, record.version);
    let buffer = this.buffers.get(file);
    if (!buffer) {
      buffer = [];
      this.buffers.set(file, buffer);
    }
    buffer.push(JSON.stringify(record));
    if (buffer.length >= this.flushEvery) this.flushFile(file, buffer);
  }

  writeMeta(meta: SessionMeta): void {
    const dir = versionDir(this.root, meta.pkg, meta.version);
    const file = path.join(dir, `${this.session}.meta.json`);
    if (this.metaWritten.has(file) || this.failed.has(dir)) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(meta, null, 2)}\n`);
      this.metaWritten.add(file);
    } catch (error) {
      this.giveUp(dir, file, error);
    }
  }

  flush(): void {
    for (const [file, buffer] of this.buffers) this.flushFile(file, buffer);
  }

  /** Flushes periodically and when the process exits or is interrupted. */
  attachToProcess(intervalMs = 2000): void {
    this.timer = setInterval(() => this.flush(), intervalMs);
    this.timer.unref();
    process.on('exit', () => this.flush());
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      const onSignal = () => {
        this.flush();
        // If nobody else handles the signal, restore the default behaviour (terminate).
        if (process.listenerCount(signal) === 1) {
          process.removeListener(signal, onSignal);
          process.kill(process.pid, signal);
        }
      };
      process.on(signal, onSignal);
    }
  }

  private fileFor(pkg: string, version: string): string {
    return path.join(versionDir(this.root, pkg, version), `${this.session}.jsonl`);
  }

  private flushFile(file: string, buffer: string[]): void {
    if (buffer.length === 0) return;
    const lines = buffer.splice(0, buffer.length);
    const dir = path.dirname(file);
    // A folder that could not be written is given up on: retrying every flush would
    // only repeat the warning (a full disk, a read-only folder).
    if (this.failed.has(dir)) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(file, `${lines.join('\n')}\n`);
    } catch (error) {
      this.giveUp(dir, file, error);
    }
  }

  /** Recording must never crash the application, nor flood its logs: one warning per folder. */
  private giveUp(dir: string, file: string, error: unknown): void {
    this.failed.add(dir);
    process.emitWarning(`shadow-upgrade: could not write ${file}: ${(error as Error).message}. Recording to this folder stops; the application is not affected.`);
  }
}
