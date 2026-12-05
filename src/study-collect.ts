/**
 * Collects the recordings for the upgrade study: for each project, clone it,
 * check out the commit before its upgrade, install it, record its tests for
 * the upgraded package, and write the cases `runStudy` reads.
 *
 * This runs each project's own code (install and tests). Run it in a
 * disposable environment; see study/Dockerfile and docs/study.md.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { listRecorded } from './recordings';
import { quoteShellArg } from './replay/install';
import type { StudyCase } from './study';

export interface StudyProject {
  /** A short name for the table; defaults to `<repository>: <package>`. */
  name?: string;
  /** Anything `git clone` accepts: a URL or a local path. */
  repo: string;
  /** The commit before the upgrade. */
  commit: string;
  /** The upgraded package. */
  package: string;
  /** The version it was upgraded to. */
  to: string;
  /** The command that runs the project's tests, e.g. `npm test`. */
  test: string;
  /** The install command; `npm ci --ignore-scripts` by default, `""` to skip. */
  install?: string;
}

export interface CommandResult {
  status: number | null;
  output: string;
}

/** Runs a shell command; replaced in tests. */
export type Exec = (command: string, cwd: string, timeoutMs: number) => CommandResult;

export interface CollectOptions {
  /** Folder the projects are cloned into. */
  work: string;
  /** The cases file to write; case folders are relative to it. */
  casesFile: string;
  /** The shadow-upgrade CLI (`dist/cli/index.js`). */
  cli: string;
  /** Limit for each command (default: 15 minutes). */
  timeoutMs?: number;
  exec?: Exec;
  onProject?: (project: StudyProject, index: number) => void;
}

export interface CollectProblem {
  name: string;
  step: 'clone' | 'checkout' | 'install' | 'record';
  message: string;
}

export interface CollectResult {
  cases: StudyCase[];
  problems: CollectProblem[];
}

const DEFAULT_INSTALL = 'npm ci --ignore-scripts';

/** Checks a parsed projects file; throws with the project number on a problem. */
export function validateProjects(value: unknown): StudyProject[] {
  if (!Array.isArray(value)) throw new Error('The projects file must contain a JSON array of projects.');
  return value.map((item: unknown, i) => {
    const entry = item as Partial<StudyProject> | null;
    const where = `Project ${i + 1}`;
    if (typeof entry !== 'object' || entry === null) throw new Error(`${where} is not an object.`);
    for (const field of ['repo', 'commit', 'package', 'to', 'test'] as const) {
      if (typeof entry[field] !== 'string' || entry[field] === '') throw new Error(`${where} needs "${field}".`);
    }
    if (!/^[0-9a-f]{7,40}$/i.test(entry.commit as string)) throw new Error(`${where}: "commit" must be a commit hash, so the project is recorded exactly as it was.`);
    if (entry.install !== undefined && typeof entry.install !== 'string') throw new Error(`${where}: "install" must be a command or "".`);
    return entry as StudyProject;
  });
}

/**
 * A folder name for a project: letters and digits joined by single dashes.
 * No dots, so a name like `..` can never point outside the work folder.
 */
export function projectFolder(project: StudyProject): string {
  const base = project.name ?? `${path.basename(project.repo).replace(/\.git$/, '')}-${project.package}`;
  return base.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
}

const runShell: Exec = (command, cwd, timeoutMs) => {
  const result = spawnSync(command, { cwd, shell: true, encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  return { status: result.error ? null : result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? result.error.message : ''}` };
};

/** The last few lines of a command's output, for a readable problem. */
const tail = (output: string): string => output.trim().split(/\r?\n/).slice(-3).join(' / ') || 'no output';

/** Collects every project, one after another; a project that fails is reported, not thrown. */
export function collectRecordings(projects: StudyProject[], options: CollectOptions): CollectResult {
  const exec = options.exec ?? runShell;
  const timeoutMs = options.timeoutMs ?? 15 * 60_000;
  const casesDir = path.dirname(path.resolve(options.casesFile));
  const cases: StudyCase[] = [];
  const problems: CollectProblem[] = [];
  fs.mkdirSync(options.work, { recursive: true });

  for (const [index, project] of projects.entries()) {
    options.onProject?.(project, index);
    const folder = projectFolder(project);
    const name = project.name ?? `${path.basename(project.repo).replace(/\.git$/, '')}: ${project.package}`;
    const dir = path.resolve(options.work, folder);
    const fail = (step: CollectProblem['step'], message: string) => problems.push({ name, step, message });

    if (!fs.existsSync(path.join(dir, '.git'))) {
      const cloned = exec(`git clone --quiet ${quoteShellArg(project.repo)} ${quoteShellArg(folder)}`, options.work, timeoutMs);
      if (cloned.status !== 0) {
        fail('clone', tail(cloned.output));
        continue;
      }
    }
    const checkedOut = exec(`git checkout --quiet --force ${quoteShellArg(project.commit)}`, dir, timeoutMs);
    if (checkedOut.status !== 0) {
      fail('checkout', tail(checkedOut.output));
      continue;
    }
    const install = project.install ?? DEFAULT_INSTALL;
    if (install !== '') {
      const installed = exec(install, dir, timeoutMs);
      if (installed.status !== 0) {
        fail('install', tail(installed.output));
        continue;
      }
    }
    // A failing test suite still records the calls it made; only an empty recording is a problem.
    // The test command is one argument, so `npm run build && npm test` runs entirely under the recorder.
    const recordingsDir = path.join(dir, '.shadow');
    const recorded = exec(`node ${quoteShellArg(options.cli)} record -p ${quoteShellArg(project.package)} --dir ${quoteShellArg(recordingsDir)} -- ${quoteShellArg(project.test)}`, dir, timeoutMs);
    if (!listRecorded(recordingsDir).some((entry) => entry.pkg === project.package)) {
      fail('record', `no calls to ${project.package} were recorded (exit code ${recorded.status ?? 'timeout'}): ${tail(recorded.output)}`);
      continue;
    }
    cases.push({ name, pkg: project.package, dir: path.relative(casesDir, recordingsDir).split(path.sep).join('/'), to: project.to });
  }
  return { cases, problems };
}
