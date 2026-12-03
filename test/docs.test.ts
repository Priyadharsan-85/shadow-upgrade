import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ENV, loadConfig } from '../src/recorder/config';
import { repoRoot } from './helpers';

const read = (...parts: string[]): string => fs.readFileSync(path.join(repoRoot, ...parts), 'utf8');

function sources(dir = path.join(repoRoot, 'src')): string {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((entry) => (entry.isDirectory() ? sources(path.join(dir, entry.name)) : entry.name.endsWith('.ts') ? fs.readFileSync(path.join(dir, entry.name), 'utf8') : ''))
    .join('\n');
}

describe('docs/troubleshooting.md', () => {
  const code = sources();

  it('only quotes messages the code can print', () => {
    const headings = [...read('docs', 'troubleshooting.md').matchAll(/^### `([^`]+)`$/gm)].map((match) => match[1] as string);
    assert.ok(headings.length >= 8, 'found the message headings');
    for (const message of headings) {
      // Placeholders (<package>, N, v2) stand for values; every literal piece in between must be in the source.
      const pieces = message
        .split(/<[^>]+>|\bN\b|\bv\d\b/)
        .map((piece) => piece.trim())
        .filter((piece) => piece.length >= 6);
      assert.ok(pieces.length > 0, `"${message}" has text to look for`);
      for (const piece of pieces) assert.ok(code.includes(piece), `"${piece}" (from the heading "${message}") is not printed by anything in src/`);
    }
  });
});

describe('docs/production.md', () => {
  const rows = new Map(
    read('docs', 'production.md')
      .split('\n')
      .filter((line) => line.startsWith('| `SHADOW_'))
      .map((line) => {
        const cells = line.split('|').map((cell) => cell.trim());
        return [(cells[1] as string).replace(/`/g, ''), { flag: cells[2] as string, fallback: cells[3] as string }] as const;
      }),
  );

  it('lists every SHADOW_* variable the recorder reads, and nothing else', () => {
    assert.deepEqual([...rows.keys()].sort(), Object.values(ENV).sort());
  });

  it('gives the defaults the recorder uses', () => {
    const defaults = loadConfig({}, '/app');
    assert.ok(rows.get(ENV.maxCalls)?.fallback.includes(String(defaults.maxCalls)), 'max calls');
    assert.ok(rows.get(ENV.sample)?.fallback.includes(String(defaults.sample)), 'sample');
    assert.ok(rows.get(ENV.dir)?.fallback.includes(path.basename(defaults.dir)), 'dir');
    assert.equal(defaults.redact, true);
    assert.match(rows.get(ENV.redact)?.fallback ?? '', /^on$/);
    assert.equal(defaults.includeDependencies, false);
    assert.match(rows.get(ENV.includeDependencies)?.fallback ?? '', /^off$/);
    assert.equal(defaults.debug, false);
    assert.match(rows.get(ENV.debug)?.fallback ?? '', /^off$/);
  });

  it('names flags that record accepts', () => {
    const help = read('src', 'cli', 'commands', 'record.ts');
    for (const [name, row] of rows) {
      for (const flag of row.flag.match(/--[a-z-]+/g) ?? []) assert.ok(help.includes(flag), `${name}: record has no ${flag}`);
    }
  });
});

/** GitHub's anchor for a heading: lower case, punctuation dropped, spaces to hyphens. */
function anchorOf(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

function markdownFiles(): string[] {
  const docs = fs.readdirSync(path.join(repoRoot, 'docs')).filter((file) => file.endsWith('.md')).map((file) => path.join('docs', file));
  return ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md', path.join('examples', 'quickcart', 'README.md'), ...docs];
}

describe('links in the documentation', () => {
  const anchors = (file: string): Set<string> => {
    const text = read(file).replace(/```[\s\S]*?```/g, '');
    return new Set([...text.matchAll(/^#{1,6} (.+)$/gm)].map((match) => anchorOf(match[1] as string)));
  };

  for (const file of markdownFiles()) {
    it(`${file} links only to files and headings that exist`, () => {
      const text = read(file).replace(/```[\s\S]*?```/g, '');
      for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = match[1] as string;
        if (/^[a-z]+:/i.test(target)) continue;
        const [relative, anchor] = target.split('#') as [string, string | undefined];
        const resolved = relative === '' ? file : path.join(path.dirname(file), relative);
        assert.ok(fs.existsSync(path.join(repoRoot, resolved)), `${file}: ${target} points to a missing file`);
        if (anchor && resolved.endsWith('.md')) assert.ok(anchors(resolved).has(anchor), `${file}: ${target} points to a missing heading`);
      }
    });
  }
});
