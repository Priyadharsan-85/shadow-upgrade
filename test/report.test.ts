import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { Report } from '../src/analyze';
import { COMMENT_LIMIT, COMMENT_MARKER, fitMarkdown, FEEDBACK_URL, PROJECT_URL, REPORT_SCHEMA_VERSION, renderJson, renderMarkdown, renderText, shouldUseColor } from '../src/report';
import { repoRoot } from './helpers';

const report: Report = {
  pkg: 'easydate',
  recordedVersion: '2.0.0',
  from: { version: '2.0.0', source: '2.0.0' },
  to: { version: '3.0.0', source: '3.0.0' },
  verdict: 'breaking',
  totals: { recorded: 10, compared: 8, same: 5, changed: 2, minor: 1, noise: 0, unstable: 1, skipped: 1, unreachable: 0 },
  groups: [
    {
      label: 'easydate.parse()',
      severity: 'breaking',
      summary: 'Used to return a value; now throws an error.',
      calls: 1,
      callsites: [{ site: 'src/import.js:7', calls: 1 }],
      examples: [{ callsite: 'src/import.js:7', args: '"soon"', before: 'Invalid Date', after: 'throws RangeError: Invalid date: soon' }],
      diffs: [],
    },
    {
      label: 'easydate.format()',
      severity: 'changed',
      summary: 'The return value changed: "05/12/2026" → "12/05/2026".',
      calls: 1204,
      callsites: [
        { site: 'src/invoice.js:42', calls: 1000 },
        { site: 'src/tracking.js:18', calls: 204 },
      ],
      examples: [{ callsite: 'src/invoice.js:42', args: 'Date(2026-12-05T00:00:00.000Z)', before: '"05/12/2026"', after: '"12/05/2026"' }],
      diffs: [],
    },
    { label: 'easydate.info()', severity: 'info', summary: '`$.quarter` is new (4).', calls: 1, callsites: [], examples: [], diffs: [] },
  ],
  warnings: ['Replay on 3.0.0 timed out; unfinished calls are reported as skipped.'],
  generatedAt: '2026-11-28T00:00:00.000Z',
  durationMs: 1234,
};

describe('markdown report', () => {
  const md = renderMarkdown(report);

  it('starts with a marker CI can find', () => {
    assert.ok(md.startsWith(`${COMMENT_MARKER}\n`));
  });

  it('names the shadow-upgrade version that wrote it in the footer', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string };
    assert.ok(md.includes(`[shadow-upgrade](${PROJECT_URL}) ${manifest.version} · `), md.slice(-300));
  });

  it('links to the feedback form, for a result that is wrong', () => {
    assert.ok(md.trimEnd().endsWith(`[Wrong result? Tell us](${FEEDBACK_URL})</sub>`), md.slice(-200));
    assert.equal(FEEDBACK_URL, `${PROJECT_URL}/issues/new?template=tried-it.yml`);
    assert.ok(fs.existsSync(path.join(repoRoot, '.github', 'ISSUE_TEMPLATE', 'tried-it.yml')), 'the form it opens');
  });

  it('shows the headline, totals and every important change', () => {
    assert.match(md, /### Shadow Upgrade: `easydate` 2\.0\.0 → 3\.0\.0/);
    assert.match(md, /This upgrade changes behaviour your app depends on/);
    // 2 changed and 1 minor: minor differences are counted apart, not as changes.
    assert.match(md, /\| Calls compared \| Same \| Changed \| Minor \| Unstable \| Not replayed \|/);
    assert.match(md, /\| 8 \| 5 \| 2 \| 1 \| 1 \| 1 \|/);
    assert.match(md, /#### 1\. 🔴 `easydate\.parse\(\)` · breaking/);
    assert.match(md, /#### 2\. 🟡 `easydate\.format\(\)` · changed/);
    assert.match(md, /\*\*Calls affected:\*\* 1,204/);
    assert.match(md, /`src\/invoice\.js:42` \(1000\), `src\/tracking\.js:18` \(204\)/);
    assert.match(md, /easydate\.format\(Date\(2026-12-05T00:00:00\.000Z\)\)\n {2}2\.0\.0: "05\/12\/2026"\n {2}3\.0\.0: "12\/05\/2026"/);
  });

  it('collapses minor differences and lists warnings', () => {
    assert.match(md, /<summary>1 minor difference \(new properties, internal state\)<\/summary>/);
    assert.match(md, /> ⚠️ Replay on 3\.0\.0 timed out/);
  });

  it('closes every code fence and details block', () => {
    assert.equal((md.match(/^````/gm) ?? []).length % 2, 0);
    assert.equal((md.match(/<details>/g) ?? []).length, (md.match(/<\/details>/g) ?? []).length);
  });

  it('limits the number of groups shown', () => {
    const short = renderMarkdown(report, { maxGroups: 1 });
    assert.match(short, /…and 1 more change\./);
    assert.doesNotMatch(short, /easydate\.format\(\)` · changed/);
  });

  it('says so when everything is safe', () => {
    const safe = renderMarkdown({ ...report, verdict: 'safe', groups: [], warnings: [] });
    assert.match(safe, /No behaviour changes found/);
  });
});

describe('text report', () => {
  it('renders without color codes by default', () => {
    const text = renderText(report);
    assert.doesNotMatch(text, /\u001b\[/);
    assert.match(text, /BREAKING {2}This upgrade changes behaviour/);
    assert.match(text, /✖ easydate\.parse\(\) {2}breaking {2}\(1 call\)/);
    assert.match(text, /at src\/invoice\.js:42 \(1000×\)/);
  });

  it('counts minor differences apart from changes, and only when there are any', () => {
    assert.match(renderText(report), /compared 8 · same 5 · changed 2 · minor 1 · unstable 1 · not replayed 1/);
    const noMinor: Report = { ...report, totals: { ...report.totals, minor: 0 } };
    assert.match(renderText(noMinor), /compared 8 · same 5 · changed 2 · unstable 1 · not replayed 1/);
    assert.match(renderMarkdown(noMinor), /\| Calls compared \| Same \| Changed \| Unstable \| Not replayed \|\n\| ---: \| ---: \| ---: \| ---: \| ---: \|\n\| 8 \| 5 \| 2 \| 1 \| 1 \|/);
  });

  it('adds color when asked', () => {
    assert.match(renderText(report, { color: true }), /\u001b\[31m/);
  });

  it('respects NO_COLOR and FORCE_COLOR', () => {
    const tty = { isTTY: true } as NodeJS.WriteStream;
    assert.equal(shouldUseColor(tty, {}), true);
    assert.equal(shouldUseColor(tty, { NO_COLOR: '1' }), false);
    assert.equal(shouldUseColor({ isTTY: false } as NodeJS.WriteStream, { FORCE_COLOR: '1' }), true);
  });
});

describe('json report', () => {
  it('is valid JSON without per-call data by default', () => {
    const parsed = JSON.parse(renderJson({ ...report, verdicts: [] }));
    assert.equal(parsed.verdict, 'breaking');
    assert.equal(parsed.calls, undefined);
    assert.equal(parsed.verdicts, undefined);
  });

  it('starts with the schema version and the tool that wrote it', () => {
    const parsed = JSON.parse(renderJson(report));
    assert.deepEqual(Object.keys(parsed).slice(0, 3), ['schemaVersion', 'tool', 'pkg']);
    assert.equal(parsed.schemaVersion, REPORT_SCHEMA_VERSION);
    assert.equal(parsed.schemaVersion, 1);
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string };
    assert.deepEqual(parsed.tool, { name: 'shadow-upgrade', version: manifest.version });
  });
});

describe('changelog in reports', () => {
  const hostile = 'format() changed, thanks @octocat <img src="https://example.com/pixel.png"> [docs](https://example.com) ````` done';
  const withChangelog: Report = {
    ...report,
    groups: report.groups.map((group) =>
      group.label === 'easydate.format()' ? { ...group, related: [{ version: '3.0.0', line: hostile }] } : group,
    ),
    changelog: { file: 'CHANGELOG.md', entries: [{ version: '3.0.0', text: `- ${hostile}\n- parse() throws` }, { version: '2.5.0', text: '- nextBusinessDay()' }] },
  };

  it('shows what the changelog says about each change, as code only', () => {
    const md = renderMarkdown(withChangelog);
    // Six backticks around a run of five: the line stays code, word for word.
    const ticks = '``````';
    assert.ok(md.includes(`- **The changelog says:**\n  - 3.0.0: ${ticks} ${hostile} ${ticks}`), md);
  });

  it('puts the whole range in a collapsed block whose fence the text cannot close', () => {
    const md = renderMarkdown(withChangelog);
    assert.match(md, /<details><summary>What CHANGELOG\.md says from 2\.0\.0 to 3\.0\.0<\/summary>\n\n``````text\n3\.0\.0\n- format\(\) changed/);
    assert.match(md, /- parse\(\) throws\n\n2\.5\.0\n- nextBusinessDay\(\)\n``````\n/, 'a six-backtick fence around a five-backtick run');
  });

  it('shows the related lines in the terminal', () => {
    assert.match(renderText(withChangelog), /easydate\.format\(\).*\n.*\n {4}changelog 3\.0\.0: format\(\) changed/);
  });

  it('keeps the changelog in the JSON output', () => {
    const parsed = JSON.parse(renderJson({ ...withChangelog, verdicts: [] }));
    assert.equal(parsed.changelog.entries.length, 2);
    assert.equal(parsed.groups[1].related[0].version, '3.0.0');
  });
});

describe('fitting a report in a pull request comment', () => {
  const template = report.groups[1] as Report['groups'][number];
  // 400 changes with long examples, and 1,000 minor differences (every one is listed):
  // far over GitHub's 65,536 characters.
  const huge: Report = {
    ...report,
    groups: [
      ...Array.from({ length: 400 }, (_, i) => ({
        ...template,
        label: `easydate.fn${i}()`,
        examples: [{ ...template.examples[0], before: `"${'a'.repeat(200)}"`, after: `"${'b'.repeat(200)}"` } as Report['groups'][number]['examples'][number]],
      })),
      ...Array.from({ length: 1000 }, (_, i) => ({ label: `easydate.extra${i}()`, severity: 'info' as const, summary: `\`$.field${i}\` is new (${'y'.repeat(80)}).`, calls: 1, callsites: [], examples: [], diffs: [] })),
    ],
    changelog: { file: 'CHANGELOG.md', entries: [{ version: '3.0.0', text: Array.from({ length: 500 }, (_, i) => `- change ${i} ${'x'.repeat(80)}`).join('\n') }] },
  };
  const balanced = (text: string) => (text.match(/<details>/g) ?? []).length === (text.match(/<\/details>/g) ?? []).length;

  it('leaves a report that fits unchanged', () => {
    assert.equal(fitMarkdown((options) => renderMarkdown(report, options), 'note'), renderMarkdown(report));
  });

  it('shows fewer details until the report fits, and says so', () => {
    assert.ok(renderMarkdown(huge).length > COMMENT_LIMIT, 'the test report must be too long');
    const fitted = fitMarkdown((options) => renderMarkdown(huge, options), 'Run it locally.');
    assert.ok(fitted.length <= COMMENT_LIMIT, String(fitted.length));
    assert.ok(fitted.startsWith(`${COMMENT_MARKER}\n> ✂️ Shortened to fit a pull request comment. Run it locally.\n`));
    assert.match(fitted, /### Shadow Upgrade: `easydate` 2\.0\.0 → 3\.0\.0/);
    assert.match(fitted, /…and [\d,]+ more changes/);
    assert.ok(balanced(fitted), 'every collapsed section is closed');
  });

  it('falls back to the summary, then to whole lines', () => {
    const tooLong = () => `${COMMENT_MARKER}\n${'line\n'.repeat(20_000)}`;
    assert.equal(fitMarkdown(tooLong, 'n', () => `${COMMENT_MARKER}\nshort\n`), `${COMMENT_MARKER}\n> ✂️ Shortened to fit a pull request comment. n\n\nshort\n`);
    const cut = fitMarkdown(tooLong, 'n', undefined, 1000);
    assert.ok(cut.length <= 1000);
    assert.ok(cut.endsWith('line\n'), 'no line is cut in half');
  });
});

describe('reasons calls were not compared', () => {
  const withReasons: Report = {
    ...report,
    reasons: [
      { status: 'skipped', reason: 'blocked by the replay sandbox (FileSystemWrite)', calls: 3 },
      { status: 'unstable', reason: 'gives a different result on every run (time, randomness or shared state)', calls: 1 },
      { status: 'skipped', reason: 'arguments cannot be rebuilt: Cannot reconstruct function "`x` @octocat"', calls: 1 },
    ],
  };

  it('lists them under the totals in the terminal', () => {
    const text = renderText(withReasons);
    assert.match(text, /not replayed 1\n {4}not replayed: 3 × blocked by the replay sandbox \(FileSystemWrite\)\n {4}unstable: 1 × gives a different result/);
  });

  it('lists at most five in the terminal', () => {
    const many: Report = { ...report, reasons: Array.from({ length: 7 }, (_, i) => ({ status: 'skipped' as const, reason: `reason ${i}`, calls: 1 })) };
    const text = renderText(many);
    assert.match(text, /reason 4\n {4}…and 2 more reasons \(--format json --calls lists every call\)/);
    assert.doesNotMatch(text, /reason 5/);
  });

  it('collapses them in Markdown and shows each reason only as code', () => {
    const markdown = renderMarkdown(withReasons);
    assert.match(markdown, /<details><summary>Why 5 calls were not compared<\/summary>/);
    assert.ok(markdown.includes('- Not replayed (3): `blocked by the replay sandbox (FileSystemWrite)`'));
    assert.ok(markdown.includes('- Not replayed (1): `` arguments cannot be rebuilt: Cannot reconstruct function "`x` @octocat" ``'));
    assert.match(markdown, /docs\/troubleshooting\.md/);
  });

  it('leaves reports where every call was compared unchanged', () => {
    assert.doesNotMatch(renderMarkdown(report), /not compared/);
    assert.doesNotMatch(renderText(report), /not replayed:/);
  });
});

describe('local model explanations in reports', () => {
  const guess = 'format() now uses MM/DD/YYYY, see [here](https://example.com) @octocat';
  const explained: Report = { ...report, groups: report.groups.map((group) => (group.label === 'easydate.format()' ? { ...group, explanation: guess } : group)) };

  it('labels the guess and shows it only as code in Markdown', () => {
    assert.ok(renderMarkdown(explained).includes(`- **A local model's guess (may be wrong):** \`${guess}\``));
  });

  it('shows the guess in the terminal', () => {
    assert.match(renderText(explained), /model's guess: format\(\) now uses MM\/DD\/YYYY/);
  });

  it('leaves reports without explanations unchanged', () => {
    assert.doesNotMatch(renderMarkdown(report), /model's guess/);
    assert.doesNotMatch(renderText(report), /model's guess/);
  });
});
