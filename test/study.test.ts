import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { RecordingStore } from '../src/recorder/store';
import { Recorder } from '../src/recorder/wrap';
import { runStudy, studyMarkdown, validateCases, type StudyRow } from '../src/study';
import { fixture, REPLAY_OPTIONS, removeDir, tempDir } from './helpers';

describe('study', () => {
  let base: string;
  let cache: string;

  before(() => {
    base = tempDir('study');
    cache = tempDir('study-cache');
    // One recorded app: two invoices formatted with the default pattern.
    const dir = path.join(base, 'shop', '.shadow');
    const store = new RecordingStore(dir, 's');
    store.writeMeta({ v: 1, session: 's', pkg: 'easydate', version: '2.0.0', node: process.version, platform: process.platform, timeZone: 'UTC', locale: 'en-US', startedAt: 0 });
    const recorder = new Recorder({ pkg: 'easydate', version: '2.0.0', session: 's', sink: (record) => store.add(record) });
    const easydate = recorder.wrapModule(require(fixture('easydate-2')), 'easydate');
    easydate.format(Date.UTC(2026, 11, 1));
    easydate.daysBetween(0, 86_400_000);
    store.flush();
  });

  after(() => {
    removeDir(base);
    removeDir(cache);
  });

  it('checks each case and keeps going when one fails', async () => {
    const seen: string[] = [];
    const cases = validateCases([
      { name: 'shop: easydate 2 → 3', pkg: 'easydate', dir: 'shop/.shadow', fromDir: fixture('easydate-2'), toDir: fixture('easydate-3') },
      { name: 'no recordings', pkg: 'easydate', dir: 'nowhere', toDir: fixture('easydate-3') },
    ]);
    const rows = await runStudy(cases, { base, cacheDir: cache, ...REPLAY_OPTIONS, onCase: (item) => seen.push(item.name ?? item.pkg) });
    assert.deepEqual(seen, ['shop: easydate 2 → 3', 'no recordings']);
    const [shop, missing] = rows as [StudyRow, StudyRow];
    assert.equal(shop.verdict, 'review');
    assert.deepEqual([shop.from, shop.to], ['2.0.0', '3.0.0']);
    assert.deepEqual([shop.totals?.compared, shop.totals?.changed], [2, 1]);
    assert.deepEqual(shop.changes, ['easydate.format()']);
    assert.match(missing.error ?? '', /No recordings found/);
  });

  it('rejects malformed cases with the case number', () => {
    assert.throws(() => validateCases({}), /JSON array/);
    assert.throws(() => validateCases([{ dir: 'x', to: '1.0.0' }]), /Case 1 needs "pkg"/);
    assert.throws(() => validateCases([{ pkg: 'a', dir: 'x' }]), /exactly one of "to" and "toDir"/);
    assert.throws(() => validateCases([{ pkg: 'a', dir: 'x', to: '2', from: '1', fromDir: 'y' }]), /both "from" and "fromDir"/);
  });

  it('summarises the study as a Markdown table', () => {
    const totals = { recorded: 3, compared: 2, same: 1, changed: 1, minor: 0, noise: 0, unstable: 1, skipped: 0, unreachable: 0 };
    const markdown = studyMarkdown([
      { name: 'a|b', pkg: 'easydate', from: '2.0.0', to: '3.0.0', verdict: 'review', totals, changes: ['easydate.format()'] },
      { name: 'broken', pkg: 'x', changes: [], error: 'No recordings found' },
    ]);
    assert.match(markdown, /\| a\\\|b \| `easydate` 2\.0\.0 → 3\.0\.0 \| review \| 2 \| 1 \| 0 \| 1 \| 0 \| `easydate\.format\(\)` \|/);
    assert.match(markdown, /\| broken \| `x` \| error \|/);
    assert.match(markdown, /2 upgrades, 1 checked, 1 with behaviour changes\. 2 calls compared, 1 changed, 0 with minor differences, 1 unstable, 0 not replayed\./);
    assert.doesNotMatch(markdown, /Why calls were not compared/, 'no section without reasons');
  });

  it('says why calls were not compared, per case', () => {
    const totals = { recorded: 3, compared: 1, same: 1, changed: 0, minor: 0, noise: 0, unstable: 0, skipped: 2, unreachable: 0 };
    const markdown = studyMarkdown([
      { name: 'site', pkg: 'marked', from: '1.0.0', to: '1.1.0', verdict: 'safe', totals, changes: [], reasons: [{ status: 'skipped', reason: 'arguments contain functions or promises', calls: 2 }] },
    ]);
    assert.match(markdown, /### Why calls were not compared\n\n- \*\*site\*\*\n {2}- not replayed \(2\): arguments contain functions or promises/);
  });

  it('counts minor differences apart from changes, and names them in their own section', () => {
    const totals = { recorded: 4, compared: 4, same: 1, changed: 0, minor: 3, noise: 0, unstable: 0, skipped: 0, unreachable: 0 };
    const markdown = studyMarkdown([
      { name: 'site', pkg: 'marked', from: '18.2.1', to: '18.4.0', verdict: 'safe', totals, changes: [], minor: ['new marked.Marked()'] },
    ]);
    assert.match(markdown, /\| safe \| 4 \| 0 \| 3 \| 0 \| 0 \| — \|/, 'no changes found, 3 minor');
    assert.match(markdown, /### Minor differences\n\n.*\n\n- \*\*site\*\*: `new marked\.Marked\(\)`/);
  });

  it('lists the projects that could not be recorded, grouped by step, most common first', () => {
    const totals = { recorded: 1, compared: 1, same: 1, changed: 0, minor: 0, noise: 0, unstable: 0, skipped: 0, unreachable: 0 };
    const rows: StudyRow[] = [{ name: 'shop', pkg: 'luxon', from: '1.0.0', to: '1.1.0', verdict: 'safe', totals, changes: [] }];
    const markdown = studyMarkdown(rows, [
      { name: 'app', step: 'install', message: 'npm ci failed' },
      { name: 'site', step: 'record', message: 'no calls to marked were recorded (exit code 0): …' },
      { name: 'blog', step: 'record', message: `no calls to dayjs were recorded: ${'x'.repeat(300)}` },
    ]);
    assert.match(markdown, /### Projects not recorded\n\n3 of 4 projects tried could not be recorded, so they are not in the table:\n\n- \*\*nothing recorded\*\* \(2\)\n {2}- site: no calls to marked/);
    assert.match(markdown, /- \*\*install failed\*\* \(1\)\n {2}- app: npm ci failed/);
    assert.match(markdown, /- blog: no calls to dayjs were recorded: x+…\n/, 'long messages are cut');
    assert.doesNotMatch(studyMarkdown(rows), /Projects not recorded/, 'no section when every project was recorded');
  });
});
