import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compareVersions } from '../src/versions';

describe('compareVersions', () => {
  it('orders releases numerically', () => {
    assert.equal(compareVersions('2.10.0', '2.9.0'), 1);
    assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
    assert.equal(compareVersions('0.9.9', '1.0.0'), -1);
  });

  it('puts prereleases before their release', () => {
    assert.equal(compareVersions('3.0.0-beta.2', '3.0.0'), -1);
    assert.equal(compareVersions('3.0.0-beta.10', '3.0.0-beta.2'), 1);
  });

  it('keeps hyphens inside a prerelease', () => {
    assert.equal(compareVersions('1.0.0-rc-2', '1.0.0-rc-1'), 1);
    assert.equal(compareVersions('1.0.0-rc-1', '1.0.0-rc'), 1);
  });

  it('ignores build metadata and a leading v', () => {
    assert.equal(compareVersions('1.0.0+build.5', '1.0.0+build.1'), 0);
    assert.equal(compareVersions('1.0.1+build', '1.0.0'), 1);
    assert.equal(compareVersions('v2.0.0', '2.0.0'), 0);
  });

  it('sorts a list the way npm does', () => {
    const sorted = ['1.0.0', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-beta.11', '1.0.0-beta.2', '0.9.0', '1.0.0-rc.1'].sort(compareVersions);
    assert.deepEqual(sorted, ['0.9.0', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0']);
  });
});
