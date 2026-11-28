import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Report } from '../src/analyze';
import { COMMENT_MARKER, renderJson, renderMarkdown, renderText, shouldUseColor } from '../src/report';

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

  it('shows the headline, totals and every important change', () => {
    assert.match(md, /### Shadow Upgrade: `easydate` 2\.0\.0 → 3\.0\.0/);
    assert.match(md, /This upgrade changes behaviour your app depends on/);
    assert.match(md, /\| 8 \| 5 \| 3 \| 1 \| 1 \|/);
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
});
