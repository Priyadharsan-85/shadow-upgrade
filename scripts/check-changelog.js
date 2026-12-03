#!/usr/bin/env node
// Checks that CHANGELOG.md has a dated section for a version before it is released:
//   node scripts/check-changelog.js            the version in package.json
//   node scripts/check-changelog.js 0.11.0     another version
// The section must look like "## 0.11.0 (2026-12-05)" and list at least one change.
// Exits with code 1 and says what is missing otherwise.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Returns the problems with the changelog section for `version`, or [] when
 * it is ready to release.
 */
function changelogProblems(changelog, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const heading = new RegExp(`^## ${escaped}(?: \\((\\d{4}-\\d{2}-\\d{2})\\))?[ \\t]*$`, 'm');
  const match = heading.exec(changelog);
  if (!match) return [`CHANGELOG.md has no "## ${version} (YYYY-MM-DD)" section. Rename "## Unreleased" to it.`];
  const problems = [];
  if (!match[1]) problems.push(`The "## ${version}" section has no date: write "## ${version} (YYYY-MM-DD)".`);
  const rest = changelog.slice(match.index + match[0].length);
  const body = rest.split(/^## /m)[0] ?? '';
  if (!/^\s*[-*] \S/m.test(body)) problems.push(`The "## ${version}" section lists no changes.`);
  return problems;
}

module.exports = { changelogProblems };

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  const version = process.argv[2] ?? JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const problems = changelogProblems(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), version);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`check-changelog: ${problem}`);
    process.exit(1);
  }
  console.log(`check-changelog: CHANGELOG.md is ready for ${version}.`);
}
