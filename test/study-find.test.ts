import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findCandidates, isMajor, JEST_CONFIG_SETUP, parseBump, rejectReason, setupFor, type Gh } from '../src/study-find';

describe('finding study candidates', () => {
  it('reads Dependabot titles', () => {
    assert.deepEqual(parseBump('Bump luxon from 3.6.1 to 3.7.2'), { pkg: 'luxon', from: '3.6.1', to: '3.7.2' });
    assert.deepEqual(parseBump('chore(deps): bump date-fns from 3.6.0 to 4.4.0'), { pkg: 'date-fns', from: '3.6.0', to: '4.4.0' });
    assert.deepEqual(parseBump('Bump @scope/pkg from 1.0.0 to 1.1.0 in /web'), { pkg: '@scope/pkg', from: '1.0.0', to: '1.1.0', dir: '/web' });
    assert.deepEqual(parseBump('Bump yaml from 2.8.1 to 2.9.1 in /'), { pkg: 'yaml', from: '2.8.1', to: '2.9.1' }, 'the root folder');
    assert.equal(parseBump('Bump the npm group with 3 updates'), undefined);
  });

  it('keeps direct dependencies in projects with a test script', () => {
    const bump = { pkg: 'luxon', from: '1', to: '2' };
    const scripts = { test: 'jest' };
    assert.equal(rejectReason(bump, { dependencies: { luxon: '^1.0.0' }, scripts }), undefined);
    assert.equal(rejectReason(bump, { devDependencies: { luxon: '^1.0.0' }, scripts }), undefined);
    assert.equal(rejectReason(bump, { dependencies: { other: '1' }, scripts }), 'luxon is not a direct dependency');
    assert.equal(rejectReason(bump, { dependencies: { luxon: '1' }, scripts: { test: 'echo "Error: no test specified" && exit 1' } }), 'no test script');
    assert.equal(rejectReason(bump, undefined), 'no package.json at the root');
    assert.match(rejectReason({ ...bump, dir: '/api' }, { dependencies: { luxon: '1' }, scripts }) ?? '', /\/api\/package\.json/);
  });

  it('adds the Jest setup file where a user would', () => {
    assert.match(setupFor({ scripts: { test: 'react-scripts test' } }) ?? '', /src\/setupTests/);
    assert.equal(setupFor({ scripts: { test: 'jest --ci' }, jest: {} }), "npm pkg set 'jest.setupFilesAfterEnv[]=shadow-upgrade/jest'");
    assert.equal(setupFor({ scripts: { test: 'jest --ci' } }), undefined, 'no Jest config found');
    assert.equal(setupFor({ scripts: { test: 'jest --ci' } }, ['README.md', 'jest.config.ts']), JEST_CONFIG_SETUP);
    assert.equal(setupFor({ scripts: { test: "LANG='en_US' TZ=UTC yarn jest" } }, ['jest.config.js']), JEST_CONFIG_SETUP);
    assert.equal(setupFor({ scripts: { test: 'jest' }, jest: {} }, ['jest.config.js']), "npm pkg set 'jest.setupFilesAfterEnv[]=shadow-upgrade/jest'", 'package.json first');
    assert.equal(setupFor({ scripts: { test: 'vitest run' } }, ['jest.config.js']), undefined, 'not run with Jest');
    assert.equal(setupFor({ scripts: { test: 'vitest run' } }), undefined);
  });

  it('turns accepted pull requests into projects, one per repository', () => {
    const manifest = (deps: Record<string, string>) => Buffer.from(JSON.stringify({ dependencies: deps, scripts: { test: 'vitest run' } })).toString('base64');
    const responses: Record<string, string> = {
      search: JSON.stringify([
        { repository: { nameWithOwner: 'acme/shop' }, title: 'Bump luxon from 3.6.1 to 3.7.2', number: 7 },
        { repository: { nameWithOwner: 'acme/shop' }, title: 'Bump luxon from 3.6.0 to 3.6.1', number: 5 },
        { repository: { nameWithOwner: 'acme/lockfile-only' }, title: 'Bump luxon from 2.0.0 to 2.5.2', number: 3 },
        { repository: { nameWithOwner: 'acme/fork' }, title: 'Bump luxon from 3.0.0 to 3.1.0', number: 2 },
        { repository: { nameWithOwner: 'acme/listed' }, title: 'Bump luxon from 3.0.0 to 3.1.0', number: 9 },
        { repository: { nameWithOwner: 'acme/other' }, title: 'Bump luxon-extra from 1.0.0 to 1.1.0', number: 4 },
      ]),
      'repos/acme/shop/pulls/7': JSON.stringify({ base: { sha: 'abc1234', repo: { fork: false } } }),
      'repos/acme/shop/contents/package.json?ref=abc1234': manifest({ luxon: '^3.6.1' }),
      'repos/acme/lockfile-only/pulls/3': JSON.stringify({ base: { sha: 'def5678', repo: { fork: false } } }),
      'repos/acme/lockfile-only/contents/package.json?ref=def5678': manifest({ express: '^4.0.0' }),
      'repos/acme/fork/pulls/2': JSON.stringify({ base: { sha: 'aaa1111', repo: { fork: true } } }),
    };
    const gh: Gh = (args) => {
      const key = args[0] === 'search' ? 'search' : (args[1] as string);
      const response = responses[key];
      if (response === undefined) throw new Error(`unexpected gh ${args.join(' ')}`);
      return response;
    };
    const skipped: string[] = [];
    const projects = findCandidates('luxon', { gh, exclude: new Set(['acme/listed']), onSkip: (pr, reason) => skipped.push(`${pr.repo}#${pr.number}: ${reason}`) });

    assert.deepEqual(projects, [
      { name: 'shop: luxon 3.6.1 → 3.7.2', repo: 'https://github.com/acme/shop.git', commit: 'abc1234', package: 'luxon', to: '3.7.2', test: 'CI=true npm test' },
    ]);
    assert.deepEqual(skipped, [
      'acme/shop#5: repository already listed',
      'acme/lockfile-only#3: luxon is not a direct dependency',
      'acme/fork#2: a fork',
      'acme/listed#9: repository already listed',
    ]);
  });

  it('tells major upgrades apart', () => {
    const bump = (from: string, to: string) => ({ pkg: 'x', from, to });
    assert.equal(isMajor(bump('3.14.2', '4.1.0')), true);
    assert.equal(isMajor(bump('2.30.0', '4.4.0')), true);
    assert.equal(isMajor(bump('3.6.0', '3.7.2')), false);
    assert.equal(isMajor(bump('0.3.1', '0.4.0')), true, 'below 1.0 a minor release can break');
    assert.equal(isMajor(bump('0.3.1', '0.3.2')), false);
    assert.equal(isMajor(bump('v1.2.0', 'v2.0.0')), true);
    assert.equal(isMajor(bump('latest', '2.0.0')), false, 'not a version');
  });

  it('searches unmerged pull requests and keeps only major upgrades when asked', () => {
    const searches: string[][] = [];
    const gh: Gh = (args) => {
      if (args[0] === 'search') {
        searches.push(args);
        return JSON.stringify([
          { repository: { nameWithOwner: 'acme/minor' }, title: 'Bump js-yaml from 4.1.0 to 4.1.1', number: 2 },
          { repository: { nameWithOwner: 'acme/major' }, title: 'Bump js-yaml from 3.14.1 to 4.1.0', number: 3 },
        ]);
      }
      if (args[1] === 'repos/acme/major/pulls/3') return JSON.stringify({ base: { sha: 'abc1234', repo: { fork: false } } });
      if (args[1] === 'repos/acme/major/contents/package.json?ref=abc1234') return Buffer.from(JSON.stringify({ dependencies: { 'js-yaml': '^3.14.1' }, scripts: { test: 'node --test' } })).toString('base64');
      throw new Error(`unexpected gh ${args.join(' ')}`);
    };
    const skipped: string[] = [];
    const projects = findCandidates('js-yaml', { gh, unmerged: true, major: true, onSkip: (pr, reason) => skipped.push(`${pr.repo}#${pr.number}: ${reason}`) });

    assert.deepEqual(projects.map((p) => p.name), ['major: js-yaml 3.14.1 → 4.1.0']);
    assert.deepEqual(skipped, ['acme/minor#2: not a major upgrade']);
    assert.ok(searches[0]?.includes('is:unmerged') && searches[0].includes('closed'), searches[0]?.join(' '));
    assert.ok(!searches[0]?.includes('--merged'));
    findCandidates('js-yaml', { gh: (args) => (args[0] === 'search' ? (searches.push(args), '[]') : '') });
    assert.ok(searches[1]?.includes('--merged'), 'merged pull requests by default');
  });

  it('looks for a jest.config file only for Jest projects without Jest config in package.json', () => {
    const asked: string[] = [];
    const gh: Gh = (args) => {
      asked.push(args.slice(0, 2).join(' '));
      if (args[0] === 'search') return JSON.stringify([{ repository: { nameWithOwner: 'acme/app' }, title: 'Bump uuid from 9.0.1 to 14.0.0', number: 4 }]);
      if (args[1] === 'repos/acme/app/pulls/4') return JSON.stringify({ base: { sha: 'abc1234', repo: { fork: false } } });
      if (args[1] === 'repos/acme/app/contents/package.json?ref=abc1234') return Buffer.from(JSON.stringify({ dependencies: { uuid: '^9.0.1' }, scripts: { test: 'jest' } })).toString('base64');
      if (args[1] === 'repos/acme/app/git/trees/abc1234') return 'babel.config.js\njest.config.js\npackage.json\n';
      throw new Error(`unexpected gh ${args.join(' ')}`);
    };
    const [project] = findCandidates('uuid', { gh });
    assert.equal(project?.setup, JEST_CONFIG_SETUP);
    assert.ok(asked.includes('api repos/acme/app/git/trees/abc1234'));
  });
});
