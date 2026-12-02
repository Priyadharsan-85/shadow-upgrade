import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { loadConfig } from '../../src/recorder/config';
import { RecordingStore, versionDir } from '../../src/recorder/store';
import type { CallRecord } from '../../src/types';

const record = (id: number): CallRecord => ({
  v: 1,
  id,
  session: 's1',
  pkg: '@acme/dates',
  version: '1.0.0',
  target: { kind: 'export', module: '@acme/dates', path: ['format'] },
  construct: false,
  async: false,
  args: [id],
  outcome: { kind: 'return', value: String(id) },
  replayable: true,
  exact: true,
  time: 0,
});

describe('RecordingStore', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-store-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('buffers records and appends them as JSON lines', () => {
    const store = new RecordingStore(root, 's1', 2);
    const file = path.join(versionDir(root, '@acme/dates', '1.0.0'), 's1.jsonl');
    store.add(record(1));
    assert.equal(fs.existsSync(file), false, 'first record stays buffered');
    store.add(record(2));
    store.add(record(3));
    store.flush();
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.deepEqual(
      lines.map((line) => (JSON.parse(line) as CallRecord).id),
      [1, 2, 3],
    );
  });

  it('stores scoped packages in folder-safe directories', () => {
    assert.equal(path.basename(versionDir(root, '@acme/dates', '1.0.0')), '@acme+dates@1.0.0');
  });

  it('warns once and stops when the folder cannot be written, without throwing', () => {
    // A file where the recordings folder should be: nothing can be created inside it.
    const blocked = path.join(root, 'not-a-folder');
    fs.writeFileSync(blocked, '');
    const store = new RecordingStore(blocked, 's1', 1);
    const warnings: string[] = [];
    const original = process.emitWarning;
    process.emitWarning = ((warning: string | Error) => warnings.push(String(warning))) as typeof process.emitWarning;
    try {
      // The session metadata is written first, as the recorder does; it fails the same way.
      store.writeMeta({ v: 1, session: 's1', pkg: '@acme/dates', version: '1.0.0', node: 'v24', platform: 'linux', timeZone: 'UTC', locale: 'en-US', startedAt: 0 });
      for (let id = 1; id <= 5; id++) store.add(record(id));
      store.flush();
      store.add(record(6));
      store.flush();
    } finally {
      process.emitWarning = original;
    }
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.match(warnings[0] ?? '', /could not write .*Recording to this folder stops; the application is not affected\./);
  });

  it('writes session metadata once', () => {
    const store = new RecordingStore(root, 's1');
    const meta = { v: 1 as const, session: 's1', pkg: 'x', version: '1.0.0', node: 'v24', platform: 'linux', timeZone: 'UTC', locale: 'en-US', startedAt: 0 };
    store.writeMeta(meta);
    store.writeMeta({ ...meta, timeZone: 'changed' });
    const saved = JSON.parse(fs.readFileSync(path.join(versionDir(root, 'x', '1.0.0'), 's1.meta.json'), 'utf8'));
    assert.equal(saved.timeZone, 'UTC');
  });
});

describe('loadConfig', () => {
  it('reads settings from the environment with safe defaults', () => {
    const cwd = path.resolve('/app');
    assert.deepEqual(loadConfig({}, cwd), {
      packages: [],
      dir: path.join(cwd, '.shadow'),
      maxCalls: 20_000,
      sample: 1,
      includeDependencies: false,
      redact: true,
      redactKeys: [],
      debug: false,
    });
    const config = loadConfig(
      { SHADOW_PACKAGES: 'dayjs, lodash,dayjs', SHADOW_DIR: 'rec', SHADOW_MAX_CALLS: '50', SHADOW_REDACT: 'off', SHADOW_REDACT_KEYS: 'aadhaar' },
      cwd,
    );
    assert.deepEqual(config.packages, ['dayjs', 'lodash']);
    assert.equal(config.dir, path.join(cwd, 'rec'));
    assert.equal(config.maxCalls, 50);
    assert.equal(config.redact, false);
    assert.deepEqual(config.redactKeys, ['aadhaar']);
    assert.equal(config.sample, 1);
  });

  it('reads the sample rate and ignores invalid ones', () => {
    assert.equal(loadConfig({ SHADOW_SAMPLE: '0.05' }).sample, 0.05);
    for (const bad of ['0', '-1', '1.5', 'abc']) assert.equal(loadConfig({ SHADOW_SAMPLE: bad }).sample, 1, bad);
  });
});
