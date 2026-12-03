import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import type { Report, Verdict } from '../analyze';
import { workflowCommand } from './annotations';
import { localModelUrl, NotLocalError, type ExplainOptions } from '../explain';
import type { Source } from '../replay/install';

/** Everything a command needs from the outside world, so commands are easy to test. */
export interface CliContext {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Whether stdout supports colors. */
  color: boolean;
  /** The current time in epoch milliseconds; tests set it. Defaults to `Date.now()`. */
  now?: number;
}

/** Wrong flags or arguments: print the message and exit with code 2. */
export class UsageError extends Error {
  override name = 'UsageError';
}

type Options = NonNullable<ParseArgsConfig['options']>;

export function parseFlags<T extends Options>(args: string[], options: T) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

export type FailOn = 'breaking' | 'changed' | 'never';

export function parseFailOn(value: string | undefined): FailOn {
  const failOn = value ?? 'breaking';
  if (failOn !== 'breaking' && failOn !== 'changed' && failOn !== 'never') {
    throw new UsageError(`--fail-on must be "breaking", "changed" or "never" (got "${failOn}")`);
  }
  return failOn;
}

/**
 * Whether a verdict reaches the --fail-on level. "changed" is the strict level:
 * anything not shown to be safe fails it, including an upgrade that could not be
 * verified at all ("unknown").
 */
export function shouldFail(verdict: Verdict, failOn: FailOn): boolean {
  if (failOn === 'never') return false;
  if (failOn === 'changed') return verdict !== 'safe';
  return verdict === 'breaking';
}

/** Why a report has the "unknown" verdict, in words. */
export function unknownReason(report: Report): string {
  const t = report.totals;
  if (t.recorded === 0) return 'there are no recorded calls for this version';
  return `none of the ${t.recorded} recorded calls could be compared on both versions (${t.unstable} unstable, ${t.skipped + t.unreachable} not replayed)`;
}

/**
 * A warning for an upgrade that could not be verified, so it is never mistaken
 * for a safe one. Inside GitHub Actions it becomes a workflow annotation.
 */
export function unverifiedWarning(subject: string, reason: string, env: NodeJS.ProcessEnv): string {
  const message = `${subject} was not verified: ${reason}. Use --fail-on changed to fail in this case.`;
  return env.GITHUB_ACTIONS === 'true' ? workflowCommand({ level: 'warning', title: 'Shadow Upgrade', message }) : `shadow-upgrade: warning: ${message}\n`;
}

/** Builds a Source from `--x <npm spec>` / `--x-dir <folder>` flags. */
export function sourceFromFlags(flag: string, spec: string | undefined, dir: string | undefined, cwd: string): Source | undefined {
  if (spec !== undefined && dir !== undefined) throw new UsageError(`Use either --${flag} or --${flag}-dir, not both`);
  if (dir !== undefined) return { kind: 'dir', path: path.resolve(cwd, dir) };
  if (spec !== undefined) {
    if (spec.trim() === '') throw new UsageError(`--${flag} needs a version`);
    return { kind: 'npm', spec };
  }
  return undefined;
}

export function parsePositiveInt(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new UsageError(`--${name} must be a positive whole number (got "${value}")`);
  return parsed;
}

/** `0.05`, `5%` -> 0.05. The rate must be above 0 and at most 1 (100%). */
export function parseSampleRate(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  const percent = text.endsWith('%');
  const parsed = Number(percent ? text.slice(0, -1) : text);
  const rate = percent ? parsed / 100 : parsed;
  if (text === '' || text === '%' || !Number.isFinite(rate) || rate <= 0 || rate > 1) {
    throw new UsageError(`--sample must be a share above 0 and at most 1, e.g. 0.05 or 5% (got "${value}")`);
  }
  return rate;
}

/** Help text shared by check and review. */
export const EXPLAIN_HELP = `      --explain             Ask a model on this machine (Ollama) to explain each
                            change. Off by default; nothing leaves the machine
      --explain-model <name>  Ollama model (default: llama3.2)
      --explain-url <url>   Ollama address, localhost only (default:
                            $SHADOW_OLLAMA_URL or http://127.0.0.1:11434)
`;

/**
 * Options for --explain, or undefined when it is off. A model address that is
 * not on this machine is a usage error, raised before anything runs.
 */
export function parseExplain(values: { explain?: boolean; 'explain-model'?: string; 'explain-url'?: string }, env: NodeJS.ProcessEnv): ExplainOptions | undefined {
  if (!values.explain) {
    if (values['explain-model'] !== undefined || values['explain-url'] !== undefined) throw new UsageError('--explain-model and --explain-url need --explain');
    return undefined;
  }
  const url = values['explain-url'] ?? env.SHADOW_OLLAMA_URL;
  try {
    if (url !== undefined) localModelUrl(url);
  } catch (error) {
    if (error instanceof NotLocalError) throw new UsageError(error.message);
    throw error;
  }
  return { ...(url !== undefined ? { url } : {}), ...(values['explain-model'] ? { model: values['explain-model'] } : {}) };
}

export const EXPLAIN_FLAGS = {
  explain: { type: 'boolean' },
  'explain-model': { type: 'string' },
  'explain-url': { type: 'string' },
} as const;

export type Format = 'text' | 'markdown' | 'json';

export function parseFormat(value: string | undefined, fallback: Format): Format {
  const format = value ?? fallback;
  if (format !== 'text' && format !== 'markdown' && format !== 'json') {
    throw new UsageError(`--format must be "text", "markdown" or "json" (got "${format}")`);
  }
  return format;
}

export function writeFile(cwd: string, file: string, content: string): string {
  const target = path.resolve(cwd, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return target;
}

export const recordingsDir = (cwd: string, dir: string | undefined): string => path.resolve(cwd, dir ?? '.shadow');
