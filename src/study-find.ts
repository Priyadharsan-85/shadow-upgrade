/**
 * Finds candidate upgrades for the study: merged Dependabot pull requests
 * that bump a direct dependency in a project with a test script. It reads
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

/**
 * The setup a user would add so Jest tests are recorded: the setup file in
 * package.json's Jest config, or in Create React App's src/setupTests.
 */
export function setupFor(manifest: Manifest): string | undefined {
  const test = manifest.scripts?.test ?? '';
  if (/(^|[\s/])react-scripts\s+test(\s|$)/.test(test)) {
    // Whichever setupTests file the project has (.js, .ts, …); a new .js one otherwise.
    return "file=$(ls src/setupTests.* 2>/dev/null | head -n 1); printf \"\\nrequire('shadow-upgrade/jest');\\n\" >> \"${file:-src/setupTests.js}\"";
  }
  if (manifest.jest !== undefined && /(^|[\s/])jest(\s|$)/.test(test)) return "npm pkg set 'jest.setupFilesAfterEnv[]=shadow-upgrade/jest'";
  return undefined;
}

export interface PullRequest {
  repo: string;
  number: number;
  title: string;
}

/** A projects.json entry for an accepted pull request. */
export function toProject(pr: PullRequest, bump: Bump, commit: string, manifest: Manifest): StudyProject {
  const setup = setupFor(manifest);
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
  /** Repositories to leave out, as `owner/name`. */
  exclude?: Set<string>;
  onSkip?: (pr: PullRequest, reason: string) => void;
}

/** Candidates for one package, newest first; at most one per repository. */
export function findCandidates(pkg: string, options: FindOptions): StudyProject[] {
  const { gh } = options;
  const found = JSON.parse(
    gh(['search', 'prs', `Bump ${pkg} from`, '--author', 'app/dependabot', '--merged', '--limit', String(options.limit ?? 30), '--json', 'repository,title,number']),
  ) as Array<{ repository: { nameWithOwner: string }; title: string; number: number }>;
  const projects: StudyProject[] = [];
  const seen = new Set(options.exclude);
  for (const hit of found) {
    const pr: PullRequest = { repo: hit.repository.nameWithOwner, number: hit.number, title: hit.title };
    const skip = (reason: string) => options.onSkip?.(pr, reason);
    const bump = parseBump(pr.title);
    if (!bump || bump.pkg !== pkg) continue;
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
    projects.push(toProject(pr, bump, commit, manifest));
  }
  return projects;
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
