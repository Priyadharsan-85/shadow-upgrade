import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { compareVersions, entriesBetween, findChangelog, memberName, parseChangelog, readChangelog, relatedLines } from '../src/changelog';
import { removeDir, tempDir } from './helpers';

const versions = (text: string) => parseChangelog(text).map((entry) => entry.version);

describe('changelog', () => {
  it('reads the common heading styles', () => {
    const keepAChangelog = '# Changelog\n\n## [Unreleased]\n\n## [3.0.0] - 2026-11-01\n### Changed\n- format() uses MM/DD/YYYY\n\n## [2.1.0] - 2026-06-01\n- Added daysBetween()\n';
    assert.deepEqual(versions(keepAChangelog), ['3.0.0', '2.1.0'], 'Unreleased is not a version');
    assert.deepEqual(parseChangelog(keepAChangelog)[0], { version: '3.0.0', text: '### Changed\n- format() uses MM/DD/YYYY' });

    assert.deepEqual(versions('# v3.0.0 (2026-11-01)\n* x\n# v2.0.0\n* y\n'), ['3.0.0', '2.0.0']);
    assert.deepEqual(versions('### Version 1.2.0\n- x\n### Version 1.1.0-beta.1\n- y\n'), ['1.2.0', '1.1.0-beta.1']);
    // History.md
    assert.deepEqual(versions('2.1.3 / 2026-02-01\n==================\n\n  * fix\n\n2.1.2 / 2025-12-01\n==================\n'), ['2.1.3', '2.1.2']);
    // A version underlined like a heading
    assert.deepEqual(versions('1.0.1\n-----\n- fix\n\n1.0.0\n=====\n- first\n'), ['1.0.1', '1.0.0']);
  });

  it('does not take versions in the text for headings', () => {
    assert.deepEqual(versions('## 2.0.0\n- Requires Node 20.0.0 now\n1.2.3 is no longer supported.\n'), ['2.0.0']);
  });

  it('strips terminal escape codes and bidirectional overrides', () => {
    const [entry] = parseChangelog('## 1.0.0\n- \u001b[2J\u001b[31mformat()\u001b[0m is ‮safe‬\n');
    assert.equal(entry?.text, '- [2J[31mformat()[0m is safe');
  });

  it('orders versions with prereleases before their release', () => {
    assert.equal(compareVersions('2.10.0', '2.9.0'), 1);
    assert.equal(compareVersions('3.0.0-beta.2', '3.0.0'), -1);
    assert.equal(compareVersions('3.0.0-beta.10', '3.0.0-beta.2'), 1);
    assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  });

  it('keeps the entries after the old version up to the new one, newest first', () => {
    const entries = parseChangelog('## 1.0.0\n## 3.0.0\n## 2.0.0\n## 2.1.0-rc.1\n## 4.0.0\n');
    assert.deepEqual(entriesBetween(entries, '2.0.0', '3.0.0').map((entry) => entry.version), ['3.0.0', '2.1.0-rc.1']);
  });

  it('finds the lines that mention a name as a whole word', () => {
    const changelog = { file: 'CHANGELOG.md', entries: parseChangelog('## 3.0.0\n- format() now uses MM/DD/YYYY\n- The formatter was rewritten\n- `DEFAULT_FORMAT` follows format\n## 2.5.0\n- parse() throws on bad input\n') };
    assert.deepEqual(relatedLines(changelog, ['format']), [
      { version: '3.0.0', line: 'format() now uses MM/DD/YYYY' },
      { version: '3.0.0', line: '`DEFAULT_FORMAT` follows format' },
    ]);
    assert.deepEqual(relatedLines(changelog, ['DEFAULT_FORMAT']), [{ version: '3.0.0', line: '`DEFAULT_FORMAT` follows format' }]);
    assert.deepEqual(relatedLines(changelog, ['parse'], 1), [{ version: '2.5.0', line: 'parse() throws on bad input' }]);
    assert.deepEqual(relatedLines(undefined, ['format']), []);
  });

  it('names the member a change is about', () => {
    assert.equal(memberName('easydate.format()', 'easydate'), 'format');
    assert.equal(memberName('easydate().add().format()', 'easydate'), 'format');
    assert.equal(memberName('easydate.DEFAULT_FORMAT', 'easydate'), 'DEFAULT_FORMAT');
    assert.equal(memberName('new decimal.js.Decimal()', 'decimal.js'), 'Decimal');
    assert.equal(memberName('decimal.js()', 'decimal.js'), undefined, 'the package itself');
    assert.equal(memberName('tinyslug()', 'tinyslug'), undefined);
  });

  it('reads the changelog file a package ships', () => {
    const dir = tempDir('changelog');
    try {
      assert.equal(findChangelog(dir), undefined);
      fs.writeFileSync(path.join(dir, 'History.md'), '3.0.0 / 2026-11-01\n==\n* format() changed\n\n2.0.0 / 2026-01-01\n==\n* first\n');
      assert.equal(findChangelog(dir), path.join(dir, 'History.md'));
      assert.deepEqual(readChangelog(dir, '2.0.0', '3.0.0'), { file: 'History.md', entries: [{ version: '3.0.0', text: '* format() changed' }] });
      assert.equal(readChangelog(dir, '3.0.0', '3.0.0'), undefined, 'no entries in range');
    } finally {
      removeDir(dir);
    }
  });
});
