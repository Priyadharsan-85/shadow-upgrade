import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CallRecord, Outcome } from '../types';
import { recordKey, type ReplayJob, type ReplayLine } from './worker';

export interface ReplayOptions {
  /** Sandbox folder produced by `installPackage`. */
  installDir: string;
  records: CallRecord[];
  /** Kill the worker after this long. */
  timeoutMs?: number;
  /** Per async call limit inside the worker. */
  callTimeoutMs?: number;
  /** Time zone the calls were recorded in. */
  timeZone?: string;
  redaction?: ReplayJob['redaction'];
  workerPath?: string;
  /**
   * Run the worker under Node's permission model (default: true). It may read
   * only shadow-upgrade itself, the package under test and its job, and write
   * only its output: no other files, child processes, worker threads or
   * native addons. Network access is not restricted by Node.
   */
  sandbox?: boolean;
}

export interface ReplayRun {
  /** Outcome per record key (`session#id`). Missing keys did not finish. */
  outcomes: Map<string, Outcome>;
  exitCode: number | null;
  timedOut: boolean;
  /** Tail of the worker's stderr, for diagnostics. */
  stderr: string;
}

/** Environment passed to the worker: enough to run Node, nothing that leaks secrets or re-enables recording. */
export function workerEnv(timeZone?: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const keep = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'LANGUAGE'];
  const env: NodeJS.ProcessEnv = {};
  for (const name of keep) {
    const value = base[name];
    if (value !== undefined) env[name] = value;
  }
  const tz = timeZone ?? base.TZ;
  if (tz) env.TZ = tz;
  env.NODE_ENV = 'production';
  return env;
}

export interface SandboxPaths {
  /** shadow-upgrade's own package folder (the worker's code). */
  toolRoot: string;
  installDir: string;
  jobFile: string;
  outFile: string;
}

/**
 * Node flags that confine the replay worker, or undefined when this Node has no
 * permission model. `--permission` is stable from Node 22.13 and 23.5; Node 20
 * and earlier 22 releases have `--experimental-permission`, and Node 20 takes
 * the readable paths as one comma-separated list.
 */
export function sandboxFlags(paths: SandboxPaths, nodeVersion: string = process.versions.node): string[] | undefined {
  const [major = 0, minor = 0] = nodeVersion.split('.').map(Number);
  if (major < 20) return undefined;
  const stable = major > 23 || (major === 23 && minor >= 5) || (major === 22 && minor >= 13);
  const reads = [paths.toolRoot, paths.installDir, paths.jobFile];
  const readFlags = major === 20 ? [`--allow-fs-read=${reads.join(',')}`] : reads.map((file) => `--allow-fs-read=${file}`);
  return [stable ? '--permission' : '--experimental-permission', ...readFlags, `--allow-fs-write=${paths.outFile}`];
}

export function defaultWorkerPath(): string {
  return path.join(__dirname, 'worker.js');
}

/** Replays records in a fresh Node.js process against the package installed in `installDir`. */
export function replay(options: ReplayOptions): Promise<ReplayRun> {
  const workerPath = options.workerPath ?? defaultWorkerPath();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-replay-'));
  const jobFile = path.join(tmp, 'job.json');
  const outFile = path.join(tmp, 'out.jsonl');
  const job: ReplayJob = {
    installDir: options.installDir,
    records: options.records,
    outFile,
    callTimeoutMs: options.callTimeoutMs ?? 10_000,
    redaction: options.redaction ?? { enabled: true, extraKeys: [] },
  };
  fs.writeFileSync(jobFile, JSON.stringify(job));

  return new Promise<ReplayRun>((resolve, reject) => {
    const flags = options.sandbox === false ? [] : (sandboxFlags({ toolRoot: path.resolve(__dirname, '..', '..'), installDir: options.installDir, jobFile, outFile }) ?? []);
    const child = spawn(process.execPath, [...flags, workerPath, jobFile], {
      cwd: options.installDir,
      env: workerEnv(options.timeZone),
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    let timedOut = false;
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs ?? 120_000);

    child.on('error', (error) => {
      clearTimeout(timer);
      fs.rmSync(tmp, { recursive: true, force: true });
      reject(error);
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      const outcomes = new Map<string, Outcome>();
      try {
        if (fs.existsSync(outFile)) {
          for (const line of fs.readFileSync(outFile, 'utf8').split('\n')) {
            if (!line.trim()) continue;
            try {
              const parsed = JSON.parse(line) as ReplayLine;
              outcomes.set(parsed.key, parsed.outcome);
            } catch {
              // A partial last line from a killed worker.
            }
          }
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
      if (exitCode !== 0 && outcomes.size === 0 && !timedOut) {
        reject(new Error(`Replay worker failed (exit code ${exitCode}).\n${stderr.trim()}`));
        return;
      }
      resolve({ outcomes, exitCode, timedOut, stderr });
    });
  });
}

export { recordKey };
