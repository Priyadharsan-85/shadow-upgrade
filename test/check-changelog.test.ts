import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { repoRoot } from './helpers';

const { changelogProblems } = require(path.join(repoRoot, 'scripts', 'check-changelog.js')) as {
  changelogProblems: (changelog: string, version: string) => string[];
};

describe('scripts/check-changelog.js', () => {
  const changelog = '# Changelog\n\n## Unreleased\n\n- Something new\n\n## 1.2.0 (2026-12-01)\n\n- Fixed: a bug\n\n## 1.1.0\n\n- Undated\n\n## 1.0.0 (2026-11-01)\n\nNothing listed.\n';

  it('accepts a dated section with changes', () => {
    assert.deepEqual(changelogProblems(changelog, '1.2.0'), []);
  });

  it('asks for a section when there is none', () => {
    assert.deepEqual(changelogProblems(changelog, '1.3.0'), ['CHANGELOG.md has no "## 1.3.0 (YYYY-MM-DD)" section. Rename "## Unreleased" to it.']);
  });

  it('asks for a date and for changes', () => {
    assert.match(changelogProblems(changelog, '1.1.0').join('\n'), /has no date/);
    assert.match(changelogProblems(changelog, '1.0.0').join('\n'), /lists no changes/);
  });

  it('does not confuse versions that share a prefix', () => {
    assert.match(changelogProblems(changelog, '1.2').join('\n'), /no "## 1\.2 \(YYYY-MM-DD\)" section/);
    assert.match(changelogProblems('## 1.2.0-rc.1 (2026-12-01)\n\n- rc\n', '1.2.0').join('\n'), /no "## 1\.2\.0/);
  });

  it("passes for this repository's current version", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string };
    assert.deepEqual(changelogProblems(fs.readFileSync(path.join(repoRoot, 'CHANGELOG.md'), 'utf8'), manifest.version), []);
  });
});
