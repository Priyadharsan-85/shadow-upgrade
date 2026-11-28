import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Repository root (tests run from build-test/test/...). */
export const repoRoot = path.resolve(__dirname, '..', '..');

export const fixture = (...parts: string[]): string => path.join(repoRoot, 'test', 'fixtures', ...parts);

export function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `shadow-${prefix}-`));
}

export function removeDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}
