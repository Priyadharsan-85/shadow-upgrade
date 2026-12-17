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
  /** The version it was upgraded to, from npm. */
  to?: string;
  /** Or a folder with the new version (relative to the projects file), e.g. one not published yet. */
  toDir?: string;
  /** A folder with the old version, when it is not the recorded version from npm. */
  fromDir?: string;
  /** The command that runs the project's tests, e.g. `npm test`. */
  test: string;
  /**
   * The install command, `""` to skip. By default it follows the lockfile:
   * `npm ci`, `pnpm install --frozen-lockfile` or `yarn install` with a frozen
   * lockfile, all without install scripts.
   */
  install?: string;
  /**
   * A command run after install and before recording, for what a user adds
   * once, such as the Jest setup file. shadow-upgrade is copied into the
   * project's node_modules first, as if it were installed.
   */
  setup?: string;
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
  /** Folder that `toDir` paths are relative to: the projects file's (default: the current folder). */
  projectsDir?: string;
  /** The shadow-upgrade CLI (`dist/cli/index.js`). */
  cli: string;
  /** Limit for each command (default: 15 minutes). */
  timeoutMs?: number;
  /**
   * Reuse a project already checked out at its commit with calls recorded for
   * its package, as an interrupted run leaves it, instead of recording again.
   */
  resume?: boolean;
  exec?: Exec;
  onProject?: (project: StudyProject, index: number) => void;
  /** Called for a project reused by `resume`. */
  onResume?: (project: StudyProject, index: number) => void;
}

export interface CollectProblem {
  name: string;
  step: 'clone' | 'checkout' | 'install' | 'setup' | 'record';
  message: string;
}

export interface CollectResult {
  cases: StudyCase[];
  problems: CollectProblem[];
}

/**
 * The install command for a checked-out project, from its lockfile, so the
 * project gets exactly the versions it ran with. npm's lockfile wins when there
 * are several; with none, `npm ci` fails and says why.
 */
export function defaultInstall(projectDir: string): string {
  const has = (file: string) => fs.existsSync(path.join(projectDir, file));
  if (has('package-lock.json') || has('npm-shrinkwrap.json')) return 'npm ci --ignore-scripts';
  if (has('pnpm-lock.yaml')) return 'pnpm install --frozen-lockfile --ignore-scripts';
  // Yarn 2 and later keep their settings in .yarnrc.yml and use other flags.
  if (has('yarn.lock')) return has('.yarnrc.yml') ? 'yarn install --immutable --mode=skip-build' : 'yarn install --frozen-lockfile --ignore-scripts';
  return 'npm ci --ignore-scripts';
}

/** Checks a parsed projects file; throws with the project number on a problem. */
export function validateProjects(value: unknown): StudyProject[] {
  if (!Array.isArray(value)) throw new Error('The projects file must contain a JSON array of projects.');
  return value.map((item: unknown, i) => {
    const entry = item as Partial<StudyProject> | null;
    const where = `Project ${i + 1}`;
    if (typeof entry !== 'object' || entry === null) throw new Error(`${where} is not an object.`);
    for (const field of ['repo', 'commit', 'package', 'test'] as const) {
      if (typeof entry[field] !== 'string' || entry[field] === '') throw new Error(`${where} needs "${field}".`);
    }
    if (!/^[0-9a-f]{7,40}$/i.test(entry.commit as string)) throw new Error(`${where}: "commit" must be a commit hash, so the project is recorded exactly as it was.`);
    if ((typeof entry.to === 'string' && entry.to !== '') === (typeof entry.toDir === 'string' && entry.toDir !== '')) throw new Error(`${where} needs exactly one of "to" and "toDir".`);
    if (entry.fromDir !== undefined && typeof entry.fromDir !== 'string') throw new Error(`${where}: "fromDir" must be a folder.`);
    if (entry.install !== undefined && typeof entry.install !== 'string') throw new Error(`${where}: "install" must be a command or "".`);
    if (entry.setup !== undefined && (typeof entry.setup !== 'string' || entry.setup === '')) throw new Error(`${where}: "setup" must be a command.`);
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

/**
 * Why an install failed. npm ends its output with where the log is, so its
 * first error lines (the code and the explanation) say more than the last ones.
 */
export function installProblem(output: string): string {
  const reasons = output
    .split(/\r?\n/)
    .filter((line) => /^npm (error|ERR!) \S/.test(line) && !/A complete log|npm help|For a full report|\/_logs\//.test(line))
    .slice(0, 3);
  return reasons.length > 0 ? reasons.join(' / ') : tail(output);
}

/** Marks a copy study-collect made, so a later run may replace it. */
const COPY_MARK = '.study-copy';

/**
 * Copies the shadow-upgrade package that `cli` belongs to into the project's
 * node_modules, so a setup file such as `shadow-upgrade/jest` resolves as it
 * would after installing it. A copy, not a link: Jest follows a link to its real
 * path, and outside node_modules it runs the project's Babel transform on
 * shadow-upgrade's own files. A copy the project installed itself is left alone;
 * a link or a copy from an earlier run is replaced.
 */
export function installShadowUpgrade(projectDir: string, cli: string): void {
  const target = path.join(projectDir, 'node_modules', 'shadow-upgrade');
  // cli is <package>/dist/cli/index.js.
  const source = path.resolve(path.dirname(cli), '..', '..');
  const existing = fs.lstatSync(target, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink()) {
    // Removes the link (or junction) itself, never what it points to.
    fs.unlinkSync(target);
  } else if (existing) {
    if (!fs.existsSync(path.join(target, COPY_MARK))) return;
    fs.rmSync(target, { recursive: true, force: true });
  }
  fs.mkdirSync(target, { recursive: true });
  for (const entry of ['package.json', 'jest.js', 'dist', 'scripts']) {
    const from = path.join(source, entry);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(target, entry), { recursive: true });
  }
  fs.writeFileSync(path.join(target, COPY_MARK), '');
}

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
    const recordingsDir = path.join(dir, '.shadow');
    const hasCalls = () => listRecorded(recordingsDir).some((entry) => entry.pkg === project.package && entry.calls > 0);
    const addCase = () => {
      const relative = (target: string) => path.relative(casesDir, target).split(path.sep).join('/');
      const local = (folder: string) => relative(path.resolve(options.projectsDir ?? process.cwd(), folder));
      const target = project.toDir !== undefined ? { toDir: local(project.toDir) } : { to: project.to as string };
      const baseline = project.fromDir !== undefined ? { fromDir: local(project.fromDir) } : {};
      cases.push({ name, pkg: project.package, dir: relative(recordingsDir), ...baseline, ...target });
    };

    if (options.resume && fs.existsSync(path.join(dir, '.git')) && hasCalls()) {
      const head = exec('git rev-parse HEAD', dir, timeoutMs);
      if (head.status === 0 && head.output.trim().toLowerCase().startsWith(project.commit.toLowerCase())) {
        options.onResume?.(project, index);
        addCase();
        continue;
      }
    }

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
    const install = project.install ?? defaultInstall(dir);
    if (install !== '') {
      const installed = exec(install, dir, timeoutMs);
      if (installed.status !== 0) {
        fail('install', installProblem(installed.output));
        continue;
      }
    }
    if (project.setup !== undefined) {
      installShadowUpgrade(dir, options.cli);
      const prepared = exec(project.setup, dir, timeoutMs);
      if (prepared.status !== 0) {
        fail('setup', tail(prepared.output));
        continue;
      }
    }
    // A failing test suite still records the calls it made; only an empty recording is a problem.
    // The test command is one argument, so `npm run build && npm test` runs entirely under the recorder.
    const recorded = exec(`node ${quoteShellArg(options.cli)} record -p ${quoteShellArg(project.package)} --dir ${quoteShellArg(recordingsDir)} -- ${quoteShellArg(project.test)}`, dir, timeoutMs);
    // A package that was loaded but never called leaves a version folder with no calls: nothing to compare.
    if (!hasCalls()) {
      fail('record', `no calls to ${project.package} were recorded (exit code ${recorded.status ?? 'timeout'}): ${tail(recorded.output)}`);
      continue;
    }
    addCase();
  }
  return { cases, problems };
}
