/**
 * Finds candidate upgrades for the study: Dependabot pull requests that bump
 * a direct dependency in a project with a test script. By default they are
 * merged ones; `unmerged` and `major` look for upgrades more likely to break. It reads
 * GitHub through the `gh` CLI and prints entries for study/projects.json;
 * whether a candidate's tests really call the package is only known after the
 * study container records it.
 */
import type { StudyProject } from './study-collect';

/** A pull request title such as `chore(deps): bump luxon from 3.6.1 to 3.7.2 in /app`. */
export interface Bump {
  pkg: string;
  from: string;
  to: string;
  /** The folder of the package.json it changed, when not the root. */
  dir?: string;
}

const BUMP = /\bbump (\S+) from (\S+) to (\S+?)(?: in (\S+))?$/i;

export function parseBump(title: string): Bump | undefined {
  const match = BUMP.exec(title.trim());
  if (!match) return undefined;
  const [, pkg, from, to, dir] = match as unknown as [string, string, string, string, string | undefined];
  const bump: Bump = { pkg, from, to };
  if (dir && dir !== '/') bump.dir = dir;
  return bump;
}

/**
 * Whether a bump crosses a major version: 1.x to 2.x, or below 1.0, 0.3.x to
 * 0.4.x, where semver lets a minor release break.
 */
export function isMajor(bump: Bump): boolean {
  const parts = (version: string) => /^v?(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number);
  const from = parts(bump.from);
  const to = parts(bump.to);
  if (!from || !to) return false;
  if (from[0] !== to[0]) return true;
  return from[0] === 0 && from[1] !== to[1];
}

/** The parts of package.json this reads. */
export interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  jest?: unknown;
}

/** Why a pull request is not a candidate, or undefined when it is one. */
export function rejectReason(bump: Bump, manifest: Manifest | undefined): string | undefined {
  if (bump.dir) return `changes ${bump.dir}/package.json, not the root`;
  if (!manifest) return 'no package.json at the root';
  if (!manifest.dependencies?.[bump.pkg] && !manifest.devDependencies?.[bump.pkg]) return `${bump.pkg} is not a direct dependency`;
  const test = manifest.scripts?.test?.trim() ?? '';
  if (test === '' || /no test specified/.test(test)) return 'no test script';
  return undefined;
}

/** The study setup step that adds shadow-upgrade/jest to a jest.config file. */
export const JEST_CONFIG_SETUP = 'node node_modules/shadow-upgrade/scripts/study-jest-setup.js';

const JEST_CONFIG = /^jest\.config\.(js|cjs|mjs|ts|json)$/;

/**
 * The setup a user would add so Jest tests are recorded: the setup file in
 * package.json's Jest config, in a jest.config file (`rootFiles`: the names at
 * the project's root), or in Create React App's src/setupTests.
 */
export function setupFor(manifest: Manifest, rootFiles: readonly string[] = []): string | undefined {
  const test = manifest.scripts?.test ?? '';
  if (/(^|[\s/])react-scripts\s+test(\s|$)/.test(test)) {
    // Whichever setupTests file the project has (.js, .ts, …); a new .js one otherwise.
    return "file=$(ls src/setupTests.* 2>/dev/null | head -n 1); printf \"\\nrequire('shadow-upgrade/jest');\\n\" >> \"${file:-src/setupTests.js}\"";
  }
  if (!/(^|[\s/])jest(\s|$)/.test(test)) return undefined;
  if (manifest.jest !== undefined) return "npm pkg set 'jest.setupFilesAfterEnv[]=shadow-upgrade/jest'";
  if (rootFiles.some((file) => JEST_CONFIG.test(file))) return JEST_CONFIG_SETUP;
  return undefined;
}

export interface PullRequest {
  repo: string;
  number: number;
  title: string;
}

/** A projects.json entry for an accepted pull request. */
export function toProject(pr: PullRequest, bump: Bump, commit: string, manifest: Manifest, rootFiles: readonly string[] = []): StudyProject {
  const setup = setupFor(manifest, rootFiles);
  return {
    name: `${pr.repo.split('/')[1] ?? pr.repo}: ${bump.pkg} ${bump.from} → ${bump.to}`,
    repo: `https://github.com/${pr.repo}.git`,
    commit,
    package: bump.pkg,
    to: bump.to,
    ...(setup ? { setup } : {}),
    // CI=true: watch-mode runners (Vitest, Jest under Create React App) run once.
    test: 'CI=true npm test',
  };
}

/** Runs `gh` with arguments and returns its output; replaced in tests. */
export type Gh = (args: string[]) => string;

export interface FindOptions {
  gh: Gh;
  /** Pull requests to look at per package (default 30). */
  limit?: number;
  /**
   * Pull requests closed without merging, often because the upgrade failed CI,
   * instead of merged ones.
   */
  unmerged?: boolean;
  /** Only bumps that cross a major version (see `isMajor`). */
  major?: boolean;
  /** Repositories to leave out, as `owner/name`. */
  exclude?: Set<string>;
  onSkip?: (pr: PullRequest, reason: string) => void;
}

/** Candidates for one package, newest first; at most one per repository. */
export function findCandidates(pkg: string, options: FindOptions): StudyProject[] {
  const { gh } = options;
  const state = options.unmerged ? ['is:unmerged', '--state', 'closed'] : ['--merged'];
  const found = JSON.parse(
    gh(['search', 'prs', `Bump ${pkg} from`, ...state, '--author', 'app/dependabot', '--limit', String(options.limit ?? 30), '--json', 'repository,title,number']),
  ) as Array<{ repository: { nameWithOwner: string }; title: string; number: number }>;
  const projects: StudyProject[] = [];
  const seen = new Set(options.exclude);
  for (const hit of found) {
    const pr: PullRequest = { repo: hit.repository.nameWithOwner, number: hit.number, title: hit.title };
    const skip = (reason: string) => options.onSkip?.(pr, reason);
    const bump = parseBump(pr.title);
    if (!bump || bump.pkg !== pkg) continue;
    if (options.major && !isMajor(bump)) {
      skip('not a major upgrade');
      continue;
    }
    if (seen.has(pr.repo)) {
      skip('repository already listed');
      continue;
    }
    let commit: string;
    let manifest: Manifest | undefined;
    try {
      const details = JSON.parse(gh(['api', `repos/${pr.repo}/pulls/${pr.number}`])) as { base: { sha: string; repo: { fork: boolean } } };
      if (details.base.repo.fork) {
        skip('a fork');
        continue;
      }
      commit = details.base.sha;
      manifest = readManifest(gh, pr.repo, commit);
    } catch (error) {
      skip(`GitHub: ${(error as Error).message.split('\n')[0]}`);
      continue;
    }
    const reason = rejectReason(bump, manifest);
    if (reason || !manifest) {
      skip(reason ?? 'no package.json');
      continue;
    }
    seen.add(pr.repo);
    // A Jest config file only matters without one in package.json: look at the root then.
    const rootFiles = /(^|[\s/])jest(\s|$)/.test(manifest.scripts?.test ?? '') && manifest.jest === undefined ? listRoot(gh, pr.repo, commit) : [];
    projects.push(toProject(pr, bump, commit, manifest, rootFiles));
  }
  return projects;
}

function listRoot(gh: Gh, repo: string, commit: string): string[] {
  try {
    return gh(['api', `repos/${repo}/git/trees/${commit}`, '--jq', '.tree[].path']).split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

function readManifest(gh: Gh, repo: string, commit: string): Manifest | undefined {
  let content: string;
  try {
    content = gh(['api', `repos/${repo}/contents/package.json?ref=${commit}`, '--jq', '.content']);
  } catch {
    return undefined;
  }
  return JSON.parse(Buffer.from(content.trim(), 'base64').toString('utf8')) as Manifest;
}
