import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface StackFrame {
  file: string;
  line: number;
  column: number;
  fn?: string;
}

const FRAME = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/;

/** Parses one V8 stack line such as `at fn (/app/src/x.js:10:5)`. */
export function parseStackLine(line: string): StackFrame | undefined {
  const match = FRAME.exec(line);
  if (!match) return undefined;
  const [, fnName, rawFile, lineNo, column] = match;
  let file = rawFile as string;
  if (file.startsWith('async ')) file = file.slice(6);
  if (file.startsWith('file://')) {
    try {
      file = fileURLToPath(file);
    } catch {
      return undefined;
    }
  }
  const frame: StackFrame = { file, line: Number(lineNo), column: Number(column) };
  const name = fnName?.replace(/^async /, '');
  if (name) frame.fn = name;
  return frame;
}

function isInternal(file: string): boolean {
  return file.startsWith('node:') || file.startsWith('internal/') || file === 'native' || !/[\\/]/.test(file);
}

export interface CallsiteOptions {
  /** Directories whose frames are never reported (the recorder itself). */
  ignoreDirs?: readonly string[];
  /** Paths are reported relative to this directory. */
  cwd?: string;
}

/** Turns an absolute path into a short, OS-independent display path. */
export function displayPath(file: string, cwd: string): string {
  const relative = path.relative(cwd, file);
  const shown = relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : file;
  return shown.split(path.sep).join('/');
}

/**
 * Finds the first stack frame that belongs to the application:
 * not Node internals, not node_modules and not the recorder.
 */
export function findAppFrame(stack: string, options: CallsiteOptions = {}): string | undefined {
  const cwd = options.cwd ?? process.cwd();
  const ignore = (options.ignoreDirs ?? []).map((dir) => path.resolve(dir) + path.sep);
  for (const line of stack.split('\n')) {
    const frame = parseStackLine(line);
    if (!frame || isInternal(frame.file)) continue;
    if (/[\\/]node_modules[\\/]/.test(frame.file)) continue;
    const resolved = path.resolve(frame.file);
    if (ignore.some((dir) => resolved.startsWith(dir))) continue;
    return `${displayPath(frame.file, cwd)}:${frame.line}`;
  }
  return undefined;
}

/** Captures the current application callsite without paying for a full Error. */
export function captureCallsite(options: CallsiteOptions = {}): string | undefined {
  const holder: { stack?: string } = {};
  const previous = Error.stackTraceLimit;
  Error.stackTraceLimit = 40;
  try {
    Error.captureStackTrace(holder, captureCallsite);
  } finally {
    Error.stackTraceLimit = previous;
  }
  return holder.stack ? findAppFrame(holder.stack, options) : undefined;
}
