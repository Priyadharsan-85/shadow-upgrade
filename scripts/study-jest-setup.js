#!/usr/bin/env node
// A study setup step for a Jest project whose config is a jest.config file: it
// adds shadow-upgrade/jest to setupFilesAfterEnv, the line a user adds once.
// The config is renamed to jest.original.config.* and a small wrapper takes its
// place, so every form of config keeps working: an object, a function, async,
// ES module or TypeScript. Run it in the project folder, after shadow-upgrade is
// linked into node_modules (study-collect does both):
//
//   "setup": "node node_modules/shadow-upgrade/scripts/study-jest-setup.js"
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SETUP = 'shadow-upgrade/jest';
const CONFIGS = ['jest.config.js', 'jest.config.cjs', 'jest.config.mjs', 'jest.config.ts', 'jest.config.json'];

// Adds the setup file to the config and to each project it defines inline.
const WITH_SETUP = `function withSetup(config) {
  const add = (c) => ({ ...c, setupFilesAfterEnv: [...(c.setupFilesAfterEnv ?? []), '${SETUP}'] });
  const out = add(config);
  if (Array.isArray(config.projects)) out.projects = config.projects.map((p) => (typeof p === 'object' && p !== null ? add(p) : p));
  return out;
}`;

function main(dir) {
  const config = CONFIGS.find((name) => fs.existsSync(path.join(dir, name)));
  if (!config) {
    process.stderr.write(`study-jest-setup: no ${CONFIGS.join(', ')} in ${dir}\n`);
    return 1;
  }
  if (fs.readFileSync(path.join(dir, config), 'utf8').includes('function withSetup(')) {
    process.stderr.write(`study-jest-setup: ${config} already adds ${SETUP}\n`);
    return 0;
  }
  const ext = path.extname(config);
  const original = `jest.original.config${ext}`;
  let type;
  try {
    type = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).type;
  } catch {
    type = undefined;
  }
  const esm = ext === '.mjs' || (ext === '.js' && type === 'module');
  let wrapper;
  let name = config;
  if (ext === '.json') {
    // A .js wrapper in place of the JSON; .cjs where .js files are ES modules.
    name = type === 'module' ? 'jest.config.cjs' : 'jest.config.js';
    wrapper = `${WITH_SETUP}\nmodule.exports = withSetup(require('./${original}'));\n`;
  } else if (ext === '.ts') {
    wrapper = `// @ts-nocheck\nimport config from './jest.original.config';\n${WITH_SETUP}\nexport default async () => withSetup(typeof config === 'function' ? await config() : config);\n`;
  } else if (esm) {
    wrapper = `import config from './${original}';\n${WITH_SETUP}\nexport default async () => withSetup(typeof config === 'function' ? await config() : config);\n`;
  } else {
    wrapper = `const loaded = require('./${original}');\nconst config = loaded && loaded.__esModule ? loaded.default : loaded;\n${WITH_SETUP}\nmodule.exports = async () => withSetup(typeof config === 'function' ? await config() : config);\n`;
  }
  fs.renameSync(path.join(dir, config), path.join(dir, original));
  fs.writeFileSync(path.join(dir, name), wrapper);
  process.stderr.write(`study-jest-setup: ${name} adds ${SETUP} to ${original}\n`);
  return 0;
}

process.exitCode = main(process.cwd());
