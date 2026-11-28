import path from 'node:path';

export interface RecorderConfig {
  /** Packages to record. */
  packages: string[];
  /** Root folder for recordings (absolute). */
  dir: string;
  /** Upper bound of stored calls per package per process. */
  maxCalls: number;
  /** Share of top-level calls to record, in (0, 1]. */
  sample: number;
  /** Record calls made by other dependencies too, not only by application code. */
  includeDependencies: boolean;
  redact: boolean;
  redactKeys: string[];
  debug: boolean;
}

export const ENV = {
  packages: 'SHADOW_PACKAGES',
  dir: 'SHADOW_DIR',
  maxCalls: 'SHADOW_MAX_CALLS',
  sample: 'SHADOW_SAMPLE',
  includeDependencies: 'SHADOW_INCLUDE_DEPENDENCIES',
  redact: 'SHADOW_REDACT',
  redactKeys: 'SHADOW_REDACT_KEYS',
  debug: 'SHADOW_DEBUG',
} as const;

const list = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const flag = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined || value === '') return fallback;
  return !['0', 'false', 'off', 'no'].includes(value.toLowerCase());
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): RecorderConfig {
  const maxCalls = Number.parseInt(env[ENV.maxCalls] ?? '', 10);
  const sample = Number(env[ENV.sample] || '1');
  return {
    packages: [...new Set(list(env[ENV.packages]))],
    dir: path.resolve(cwd, env[ENV.dir] || '.shadow'),
    maxCalls: Number.isFinite(maxCalls) && maxCalls > 0 ? maxCalls : 20_000,
    sample: Number.isFinite(sample) && sample > 0 && sample <= 1 ? sample : 1,
    includeDependencies: flag(env[ENV.includeDependencies], false),
    redact: flag(env[ENV.redact], true),
    redactKeys: list(env[ENV.redactKeys]),
    debug: flag(env[ENV.debug], false),
  };
}
