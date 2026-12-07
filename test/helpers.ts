import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sandboxSupported } from '../src/replay/runner';

/**
 * Replay options for tests: sandboxed wherever Node can (22.13+ / 23.5+). On
 * Node 20, replay refuses to run unconfined unless asked to, so tests ask.
 */
export const REPLAY_OPTIONS: { sandbox?: false } = sandboxSupported() ? {} : { sandbox: false };

/** Repository root (tests run from build-test/test/...). */
export const repoRoot = path.resolve(__dirname, '..', '..');

export const fixture = (...parts: string[]): string => path.join(repoRoot, 'test', 'fixtures', ...parts);

export function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `shadow-${prefix}-`));
}

export function removeDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}
