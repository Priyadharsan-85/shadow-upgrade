import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fixture, removeDir, repoRoot, tempDir } from './helpers';

const CLI = path.join(repoRoot, 'dist', 'cli', 'index.js');

/** Field names in the first column of the first table after `heading` in docs/recording-format.md. */
function documentedFields(heading: string): Set<string> {
  const doc = fs.readFileSync(path.join(repoRoot, 'docs', 'recording-format.md'), 'utf8');
  const start = doc.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `docs/recording-format.md has no "${heading}" section`);
  const section = doc.slice(start + heading.length + 2).split(/\n## /)[0] ?? '';
  const names = section
    .split('\n')
    .filter((line) => line.startsWith('| `'))
    .flatMap((line) => [...(line.split('|')[1] ?? '').matchAll(/`([a-zA-Z]+)`/g)].map((match) => match[1] as string));
  return new Set(names);
}

const APP = `'use strict';
const easydate = require('easydate');
const D = Date.UTC(2026, 11, 5);
easydate.format(D);
easydate(D).add(1).format();
easydate.sortBy([{ at: D }, { at: D + 1 }], (item) => item.at);
console.log(easydate.DEFAULT_FORMAT);
try { easydate.format(Promise.resolve(D)); } catch {}
`;

describe('docs/recording-format.md', () => {
  let app: string;
  let records: Array<Record<string, unknown>>;
  let meta: Record<string, unknown>;

  before(() => {
    app = tempDir('format-docs');
    fs.cpSync(fixture('easydate-2'), path.join(app, 'node_modules', 'easydate'), { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'app', private: true, dependencies: { easydate: '^2.0.0' } }));
    fs.writeFileSync(path.join(app, 'app.js'), APP);
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
    delete env.NODE_OPTIONS;
    // --sample 0.999 writes the optional `sample` field and still records every call here.
    const result = spawnSync(process.execPath, [CLI, 'record', '--sample', '0.999', '--', 'node', 'app.js'], { cwd: app, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const dir = path.join(app, '.shadow', 'recordings', 'easydate@2.0.0');
    const files = fs.readdirSync(dir);
    records = files
      .filter((file) => file.endsWith('.jsonl'))
      .flatMap((file) => fs.readFileSync(path.join(dir, file), 'utf8').trim().split('\n'))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    meta = JSON.parse(fs.readFileSync(path.join(dir, files.find((file) => file.endsWith('.meta.json')) as string), 'utf8')) as Record<string, unknown>;
  });

  after(() => removeDir(app));

  it('documents every field of a call record', () => {
    const documented = documentedFields('## Call record');
    assert.ok(records.length >= 4, 'the app made calls');
    for (const record of records) {
      for (const key of Object.keys(record)) assert.ok(documented.has(key), `"${key}" is written but not documented under "## Call record"`);
    }
  });

  it('documents every field of the session metadata', () => {
    const documented = documentedFields('## Session metadata');
    assert.ok('sample' in meta && 'redaction' in meta, 'the optional fields were written');
    for (const key of Object.keys(meta)) assert.ok(documented.has(key), `"${key}" is written but not documented under "## Session metadata"`);
  });

  it('documents every encoded value tag that was written', () => {
    const documented = documentedFields('## Encoded values');
    const tags = new Set<string>();
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') {
        const tag = (value as { $t?: unknown }).$t;
        if (typeof tag === 'string') tags.add(tag);
        Object.values(value).forEach(visit);
      }
    };
    records.forEach((record) => visit([record.args, record.outcome, record.callbacks]));
    assert.ok(tags.size > 0);
    for (const tag of tags) assert.ok(documented.has(tag), `tag "${tag}" is written but not documented`);
  });
});
