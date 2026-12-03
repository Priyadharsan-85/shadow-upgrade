import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as api from '../src/index';

describe('public API', () => {
  it('exports the same runtime names; removing one is a breaking change', () => {
    // Adding a name: add it here. Removing or renaming one needs a major version.
    assert.deepEqual(Object.keys(api).sort(), [
      'AnalyzeError',
      'RECORDING_FORMAT',
      'REPORT_SCHEMA_VERSION',
      'Recorder',
      'RecordingStore',
      'analyze',
      'classify',
      'compareVersions',
      'createRedactor',
      'decode',
      'detectDependencyChanges',
      'diffDependencies',
      'diffOutcomes',
      'diffValues',
      'directDependencyVersions',
      'encode',
      'groupChanges',
      'installPackage',
      'isNoise',
      'listRecorded',
      'listSessions',
      'loadRecordings',
      'makeLabeler',
      'parsePackageSpec',
      'partitionNoise',
      'renderJson',
      'renderMarkdown',
      'renderText',
      'replay',
      'totalsOf',
      'verdictOf',
    ]);
  });

  it('reads and writes recording format 1 and report schema 1', () => {
    assert.equal(api.RECORDING_FORMAT, 1);
    assert.equal(api.REPORT_SCHEMA_VERSION, 1);
  });
});
