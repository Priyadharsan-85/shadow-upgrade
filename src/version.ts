import fs from 'node:fs';
import path from 'node:path';

let cached: string | undefined;

/** Version of this tool, read from the nearest package.json named "shadow-upgrade". */
export function toolVersion(): string {
  if (cached) return cached;
  let dir = __dirname;
  for (;;) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string; version?: string };
      if (manifest.name === 'shadow-upgrade' && manifest.version) return (cached = manifest.version);
    } catch {
      // keep walking up
    }
    const parent = path.dirname(dir);
    if (parent === dir) return 'unknown';
    dir = parent;
  }
}
