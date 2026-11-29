import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { repoRoot } from './helpers';

const dist = path.join(repoRoot, 'dist');

function filesUnder(dir: string, suffix: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(full, suffix);
    return entry.name.endsWith(suffix) ? [full] : [];
  });
}

describe('published package', () => {
  it('ships source maps that carry their own TypeScript sources', () => {
    const maps = filesUnder(dist, '.js.map');
    assert.ok(maps.length > 10, `expected the build to emit source maps in ${dist}`);
    for (const file of maps) {
      const map = JSON.parse(fs.readFileSync(file, 'utf8')) as { sources: string[]; sourcesContent?: (string | null)[] };
      const name = path.relative(dist, file);
      assert.equal(map.sourcesContent?.length, map.sources.length, `${name} has no embedded sources`);
      // The embedded text is the real source file, because src/ itself is not published.
      const source = path.resolve(path.dirname(file), map.sources[0] ?? '');
      assert.equal(map.sourcesContent?.[0], fs.readFileSync(source, 'utf8'), `${name} embeds a different version of ${path.relative(repoRoot, source)}`);
    }
  });
});
