import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChangeGroup, Report } from '../src/analyze';
import { changeAnnotations, escapeData, escapeProperty, MAX_ANNOTATIONS, workflowCommand } from '../src/cli/annotations';
import { unverifiedWarning } from '../src/cli/context';

const group = (label: string, severity: ChangeGroup['severity'], sites: string[]): ChangeGroup => ({
  label,
  severity,
  summary: `${label} changed`,
  calls: sites.length,
  callsites: sites.map((site) => ({ site, calls: 1 })),
  examples: [],
  diffs: [],
});

const report = (pkg: string, groups: ChangeGroup[]): Report => ({
  pkg,
  recordedVersion: '1.0.0',
  from: { version: '1.0.0', source: '1.0.0' },
  to: { version: '2.0.0', source: '2.0.0' },
  verdict: 'review',
  totals: { recorded: 1, compared: 1, same: 0, changed: 1, minor: 0, noise: 0, unstable: 0, skipped: 0, unreachable: 0 },
  groups,
  warnings: [],
  generatedAt: '2026-12-03T00:00:00.000Z',
  durationMs: 1,
});

describe('GitHub Actions annotations', () => {
  it('escapes messages and properties as GitHub requires', () => {
    assert.equal(escapeData('100% done\r\nnext'), '100%25 done%0D%0Anext');
    assert.equal(escapeProperty('a: b, c'), 'a%3A b%2C c');
    assert.equal(
      workflowCommand({ level: 'warning', file: 'src/a,b.js', line: 5, title: 'Shadow Upgrade: x.f()', message: 'was "1":\nnow 2' }),
      '::warning file=src/a%2Cb.js,line=5,title=Shadow Upgrade%3A x.f()::was "1":%0Anow 2\n',
    );
    assert.equal(workflowCommand({ level: 'notice', message: 'plain' }), '::notice::plain\n');
  });

  it('escapes the "not verified" warning too', () => {
    assert.equal(unverifiedWarning('x 1 → 2', 'the check failed (100% broken)', { GITHUB_ACTIONS: 'true' }), '::warning title=Shadow Upgrade::x 1 → 2 was not verified: the check failed (100%25 broken). Use --fail-on changed to fail in this case.\n');
  });

  it('annotates call sites, breaking changes first, errors for breaking and warnings for the rest', () => {
    const annotations = changeAnnotations([
      report('ms', [group('ms()', 'changed', ['src/time.js:3']), group('ms.extra', 'info', ['src/time.js:9'])]),
      report('dayjs', [group('dayjs().format()', 'breaking', ['src/invoice.js:5', 'src/cart.js:12'])]),
    ]);
    assert.deepEqual(
      annotations.map((a) => [a.level, a.file, a.line, a.title]),
      [
        ['error', 'src/invoice.js', 5, 'Shadow Upgrade: dayjs().format() (dayjs 1.0.0 → 2.0.0)'],
        ['error', 'src/cart.js', 12, 'Shadow Upgrade: dayjs().format() (dayjs 1.0.0 → 2.0.0)'],
        ['warning', 'src/time.js', 3, 'Shadow Upgrade: ms() (ms 1.0.0 → 2.0.0)'],
      ],
    );
    assert.equal(annotations[0]?.message, 'dayjs().format() changed');
  });

  it('keeps to three sites per change and ten in all, and skips sites without a line', () => {
    const many = Array.from({ length: 8 }, (_, i) => group(`f${i}()`, 'changed', ['a.js:1', 'b.js:2', 'c.js:3', 'd.js:4']));
    const annotations = changeAnnotations([report('p', many)]);
    assert.equal(annotations.length, MAX_ANNOTATIONS);
    assert.deepEqual(annotations.slice(0, 4).map((a) => `${a.title} ${a.file}`), ['Shadow Upgrade: f0() (p 1.0.0 → 2.0.0) a.js', 'Shadow Upgrade: f0() (p 1.0.0 → 2.0.0) b.js', 'Shadow Upgrade: f0() (p 1.0.0 → 2.0.0) c.js', 'Shadow Upgrade: f1() (p 1.0.0 → 2.0.0) a.js']);
    assert.deepEqual(changeAnnotations([report('p', [group('g()', 'changed', ['<anonymous>'])])]), []);
  });
});
