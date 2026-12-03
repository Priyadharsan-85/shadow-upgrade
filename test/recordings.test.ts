import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { RecordingStore, versionDir } from '../src/recorder/store';
import { listRecorded, listSessions, loadRecordings, matchesSpec, newerFormatWarning, parsePackageSpec, parseVersionFolder, recordedVersions } from '../src/recordings';
import type { CallRecord } from '../src/types';

const record = (session: string, id: number, version = '2.0.0', replayable = true): CallRecord => ({
  v: 1,
  id,
  session,
  pkg: '@acme/dates',
  version,
  target: { kind: 'export', module: '@acme/dates', path: ['format'] },
  construct: false,
  async: false,
  args: [id],
  outcome: { kind: 'return', value: id },
  replayable,
  exact: true,
  time: 0,
});

describe('recordings', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-recordings-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('parses version folder names', () => {
    assert.deepEqual(parseVersionFolder('@acme+dates@1.2.3'), { pkg: '@acme/dates', version: '1.2.3' });
    assert.deepEqual(parseVersionFolder('dayjs@1.11.0-beta.1'), { pkg: 'dayjs', version: '1.11.0-beta.1' });
    assert.equal(parseVersionFolder('no-version'), undefined);
  });

  it('parses package specs, scoped or not, with or without a version', () => {
    assert.deepEqual(parsePackageSpec('dayjs'), { pkg: 'dayjs' });
    assert.deepEqual(parsePackageSpec('dayjs@1.11.0'), { pkg: 'dayjs', version: '1.11.0' });
    assert.deepEqual(parsePackageSpec('@acme/dates'), { pkg: '@acme/dates' });
    assert.deepEqual(parsePackageSpec('@acme/dates@2.0.0-rc.1'), { pkg: '@acme/dates', version: '2.0.0-rc.1' });
    assert.deepEqual(parsePackageSpec('dayjs@'), { pkg: 'dayjs' });
    assert.equal(matchesSpec({ pkg: 'dayjs', version: '1.0.0' }, { pkg: 'dayjs' }), true);
    assert.equal(matchesSpec({ pkg: 'dayjs', version: '1.0.0' }, { pkg: 'dayjs', version: '2.0.0' }), false);
    assert.equal(matchesSpec({ pkg: 'dayjs-ext', version: '1.0.0' }, { pkg: 'dayjs' }), false);
  });

  it('lists and loads sessions in call order', () => {
    const a = new RecordingStore(root, 'a');
    const b = new RecordingStore(root, 'b');
    // Async calls are written when they settle, so files are not always in id order.
    a.add(record('a', 2));
    a.add(record('a', 1, '2.0.0', false));
    b.add(record('b', 1));
    a.add(record('a', 1, '1.0.0'));
    a.flush();
    b.flush();
    fs.appendFileSync(path.join(versionDir(root, '@acme/dates', '2.0.0'), 'a.jsonl'), '{"truncated\n');

    assert.deepEqual(
      listRecorded(root).map(({ pkg, version, sessions, calls, replayable, newer }) => ({ pkg, version, sessions, calls, replayable, newer })),
      [
        { pkg: '@acme/dates', version: '1.0.0', sessions: 1, calls: 1, replayable: 1, newer: 0 },
        { pkg: '@acme/dates', version: '2.0.0', sessions: 2, calls: 3, replayable: 2, newer: 0 },
      ],
    );
    assert.deepEqual(recordedVersions(root, '@acme/dates'), ['1.0.0', '2.0.0']);

    const loaded = loadRecordings(root, '@acme/dates');
    assert.ok(loaded);
    assert.equal(loaded.version, '2.0.0', 'defaults to the version with the most calls');
    assert.deepEqual(
      loaded.records.map((r) => `${r.session}#${r.id}`),
      ['a#1', 'a#2', 'b#1'],
    );
    assert.equal(loaded.malformed, 1);

    assert.equal(loadRecordings(root, '@acme/dates', '1.0.0')?.records.length, 1);
    assert.equal(loadRecordings(root, 'missing'), undefined);
  });

  it('lists sessions oldest first, by metadata or file time', () => {
    const old = new RecordingStore(root, 'old');
    old.writeMeta({ v: 1, session: 'old', pkg: '@acme/dates', version: '2.0.0', node: 'v24', platform: 'linux', timeZone: 'UTC', locale: 'en', startedAt: 1_000 });
    old.add(record('old', 1));
    old.add(record('old', 2));
    old.flush();
    const bare = new RecordingStore(root, 'bare');
    bare.add(record('bare', 1));
    bare.flush();
    const bareFile = path.join(versionDir(root, '@acme/dates', '2.0.0'), 'bare.jsonl');
    fs.utimesSync(bareFile, new Date(5_000), new Date(5_000));

    const sessions = listSessions(root);
    assert.deepEqual(
      sessions.map(({ session, startedAt, calls, files }) => ({ session, startedAt, calls, files: files.map((file) => path.basename(file)) })),
      [
        { session: 'old', startedAt: 1_000, calls: 2, files: ['old.jsonl', 'old.meta.json'] },
        { session: 'bare', startedAt: 5_000, calls: 1, files: ['bare.jsonl'] },
      ],
    );
  });

  it('lists versions in semver order', () => {
    const store = new RecordingStore(root, 'a');
    for (const version of ['2.0.0', '2.0.0-rc.1', '10.0.0', '2.0.0-beta.2', '9.1.0']) store.add(record('a', 1, version));
    store.flush();
    assert.deepEqual(recordedVersions(root, '@acme/dates'), ['2.0.0-beta.2', '2.0.0-rc.1', '2.0.0', '9.1.0', '10.0.0']);
  });

  it('counts records in a newer format apart from unreadable lines', () => {
    const store = new RecordingStore(root, 'a');
    store.add(record('a', 1));
    store.flush();
    const file = path.join(versionDir(root, '@acme/dates', '2.0.0'), 'a.jsonl');
    const future = (id: number, v: number) => JSON.stringify({ ...record('a', id), v });
    fs.appendFileSync(file, `${future(2, 2)}\n${future(3, 2)}\n${future(4, 3)}\n{"v":0}\n`);

    const loaded = loadRecordings(root, '@acme/dates');
    assert.ok(loaded);
    assert.deepEqual(loaded.records.map((r) => r.id), [1]);
    assert.deepEqual(loaded.newer, { 2: 2, 3: 1 });
    assert.equal(loaded.malformed, 1, 'v: 0 is not a newer format');
  });

  it('describes newer formats in one warning', () => {
    assert.equal(newerFormatWarning({}), undefined);
    const warning = newerFormatWarning({ 3: 1, 2: 2 });
    assert.ok(warning);
    assert.match(warning, /^3 record\(s\) use recording format v2, v3, which this version of shadow-upgrade \(format v1\) does not read/);
    assert.match(warning, /Upgrade shadow-upgrade/);
  });
});
