#!/usr/bin/env node
// Packs the package exactly as `npm publish` would, then checks the tarball:
//   - every entry point in package.json is inside it
//   - no tests, TypeScript sources or local recordings leak into it
//   - installed into an empty project, the CLI runs and reports the right version
// Run after `npm run build`. Exits with code 1 and a list of problems on failure.
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const problems = [];

// Under `npm run`, npm_execpath is npm's own CLI script: running it with node
// avoids a shell (npm is npm.cmd on Windows) and its quoting problems.
const npmCli = process.env.npm_execpath && /npm-cli\.js$/.test(process.env.npm_execpath) ? process.env.npm_execpath : undefined;

function npm(args, cwd) {
  const [command, fullArgs, shell] = npmCli ? [process.execPath, [npmCli, ...args], false] : ['npm', args, process.platform === 'win32'];
  const result = spawnSync(command, fullArgs, { cwd, encoding: 'utf8', shell });
  if (result.status !== 0) {
    throw new Error(`npm ${args.join(' ')} failed:\n${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-upgrade-pack-'));
try {
  // --ignore-scripts: check what is already built, without rebuilding.
  const [packed] = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--pack-destination', work], root));
  const files = new Set(packed.files.map((file) => file.path));

  const required = [
    'package.json',
    'README.md',
    'LICENSE',
    'action.yml',
    'jest.js',
    manifest.main,
    manifest.types,
    ...Object.values(manifest.bin),
    ...Object.values(manifest.exports).flatMap((target) => (typeof target === 'string' ? [target] : Object.values(target))),
  ].map((file) => file.replace(/^\.\//, ''));
  for (const file of new Set(required)) {
    if (!files.has(file)) problems.push(`missing from the package: ${file}`);
  }

  const leaked = [...files].filter((file) => /^(src|test|build-test|scripts|examples|docs)\//.test(file) || file.startsWith('.shadow/'));
  for (const file of leaked) problems.push(`should not be published: ${file}`);

  // Install the tarball into an empty project and run the CLI the way users do.
  const app = path.join(work, 'app');
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'check-package', private: true }));
  npm(['install', '--no-audit', '--no-fund', '--ignore-scripts', path.join(work, packed.filename)], app);
  const version = npm(['exec', '--no', '--', 'shadow-upgrade', '--version'], app).trim();
  if (version !== manifest.version) problems.push(`the installed CLI reports version "${version}", expected "${manifest.version}"`);

  // Jest 26 and 27 ignore "exports" and look for shadow-upgrade/jest as a file.
  const jestFile = path.join(app, 'node_modules', 'shadow-upgrade', 'jest.js');
  const loaded = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(jestFile)})`], { cwd: app, encoding: 'utf8' });
  if (loaded.status !== 0) problems.push(`shadow-upgrade/jest.js does not load without "exports":\n${loaded.stderr}`);

  console.log(`${packed.filename}: ${packed.entryCount} files, ${(packed.size / 1024).toFixed(1)} kB packed`);
} catch (error) {
  problems.push(error.message);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}

if (problems.length > 0) {
  console.error(`Package check failed:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  process.exit(1);
}
console.log('Package check passed: entry points present, nothing private included, CLI runs.');
