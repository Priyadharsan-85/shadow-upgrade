import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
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
