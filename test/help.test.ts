import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { CHECK_FLAGS, CHECK_HELP } from '../src/cli/commands/check';
import { DOCTOR_FLAGS, DOCTOR_HELP } from '../src/cli/commands/doctor';
import { RECORD_FLAGS, RECORD_HELP } from '../src/cli/commands/record';
import { REVIEW_FLAGS, REVIEW_HELP } from '../src/cli/commands/review';
import { CLEAN_FLAGS, CLEAN_HELP, STATS_FLAGS, STATS_HELP } from '../src/cli/commands/stats';
import { HELP } from '../src/cli/index';
import { repoRoot } from './helpers';

const commands: Array<[string, object, string]> = [
  ['record', RECORD_FLAGS, RECORD_HELP],
  ['check', CHECK_FLAGS, CHECK_HELP],
  ['review', REVIEW_FLAGS, REVIEW_HELP],
  ['stats', STATS_FLAGS, STATS_HELP],
  ['clean', CLEAN_FLAGS, CLEAN_HELP],
  ['doctor', DOCTOR_FLAGS, DOCTOR_HELP],
];

describe('command help', () => {
  for (const [name, flags, help] of commands) {
    it(`${name} --help describes every flag ${name} accepts`, () => {
      for (const [flag, option] of Object.entries(flags) as Array<[string, { short?: string }]>) {
        if (flag === 'help') continue;
        assert.match(help, new RegExp(`--${flag}\\b`), `${name} accepts --${flag} but its help does not mention it`);
        if (option.short) assert.match(help, new RegExp(`-${option.short}, --${flag}\\b`), `${name}: -${option.short} is not shown next to --${flag}`);
      }
    });

    it(`${name} --help mentions no flag ${name} rejects`, () => {
      for (const match of help.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g)) {
        assert.ok((match[1] as string) in flags, `${name} help mentions --${match[1]}, which ${name} does not accept`);
      }
    });
  }
});

describe('command list', () => {
  const names = commands.map(([name]) => name).sort();

  it('the main help lists every command', () => {
    const block = HELP.slice(HELP.indexOf('Commands:'), HELP.indexOf('\n\n', HELP.indexOf('Commands:')));
    const listed = [...block.matchAll(/^ {2}([a-z]+)\b/gm)].map((match) => match[1] as string).sort();
    assert.deepEqual(listed, names);
  });

  it("the README's CLI reference lists every command", () => {
    const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
    const section = readme.slice(readme.indexOf('## CLI reference'));
    const listed = [...section.matchAll(/^\| `([a-z]+)\b/gm)].map((match) => match[1] as string);
    assert.deepEqual([...new Set(listed)].sort(), names);
  });
});
