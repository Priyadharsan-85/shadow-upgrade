import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { analyze, type CallVerdict, type Report } from '../src/analyze';
import { RecordingStore } from '../src/recorder/store';
import { Recorder } from '../src/recorder/wrap';
import { renderJson } from '../src/report';
import { fixture, REPLAY_OPTIONS, removeDir, repoRoot, tempDir } from './helpers';

/** Field names in the first column of the table under `heading` in docs/json-report.md. */
function documentedFields(heading: string): string[] {
  const doc = fs.readFileSync(path.join(repoRoot, 'docs', 'json-report.md'), 'utf8');
  const start = doc.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `docs/json-report.md has no "${heading}" section`);
  const section = doc.slice(start + heading.length + 2).split(/\n#{2,3} /)[0] ?? '';
  return section
    .split('\n')
    .filter((line) => line.startsWith('| `'))
    .flatMap((line) => [...(line.split('|')[1] ?? '').matchAll(/`([a-zA-Z]+)`/g)].map((match) => match[1] as string));
}

describe('docs/json-report.md', () => {
  let dir: string;
  let cache: string;
  let json: Record<string, unknown>;

  before(async () => {
    dir = tempDir('json-docs');
    cache = tempDir('json-docs-cache');
    const store = new RecordingStore(dir, 's');
    const recorder = new Recorder({ pkg: 'easydate', version: '2.0.0', session: 's', sink: (record) => store.add(record) });
    const easydate = recorder.wrapModule(require(fixture('easydate-2')), 'easydate');
    easydate.format(Date.UTC(2026, 11, 5));
    easydate.parse('not a date');
    easydate.randomId();
    store.flush();
    const report: Report & { verdicts: CallVerdict[] } = await analyze({
      pkg: 'easydate',
      dir,
      from: { kind: 'dir', path: fixture('easydate-2') },
      to: { kind: 'dir', path: fixture('easydate-3') },
      install: { cacheDir: cache },
      ...REPLAY_OPTIONS,
    });
    json = JSON.parse(renderJson(report, { includeCalls: true })) as Record<string, unknown>;
  });

  after(() => {
    removeDir(dir);
    removeDir(cache);
  });

  const assertDocumented = (heading: string, object: unknown) => {
    const documented = new Set(documentedFields(heading));
    for (const key of Object.keys(object as object)) assert.ok(documented.has(key), `"${key}" is in the report but not under "${heading}"`);
  };

  it('documents every top-level field', () => assertDocumented('## Top level', json));

  it('documents every total', () => {
    assertDocumented('## `totals`', json.totals);
    assert.deepEqual(new Set(documentedFields('## `totals`')), new Set(Object.keys(json.totals as object)));
  });

  it('documents every field of a change group and its diffs', () => {
    const group = (json.groups as Array<Record<string, unknown>>)[0];
    assertDocumented('## `groups[]`', group);
    assertDocumented('### `diffs[]`', (group?.diffs as unknown[])[0]);
  });

  it('documents every field of reasons and calls', () => {
    assertDocumented('## `reasons[]`', (json.reasons as unknown[])[0]);
    for (const call of json.calls as unknown[]) assertDocumented('## `calls[]` (with `--calls`)', call);
  });
});
