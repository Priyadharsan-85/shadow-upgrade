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

/** Per file: its display path when it belongs to the application, or null when it never does. */
const decisions = new Map<string, string | null>();
const MAX_DECISIONS = 2000;

function decide(file: string, options: CallsiteOptions): string | null {
  const cwd = options.cwd ?? process.cwd();
  const ignore = options.ignoreDirs ?? [];
  const key = `${cwd}\0${ignore.join('\0')}\0${file}`;
  const cached = decisions.get(key);
  if (cached !== undefined) return cached;
  let decision: string | null = null;
  let resolvedFile = file;
  if (resolvedFile.startsWith('file://')) {
    try {
      resolvedFile = fileURLToPath(resolvedFile);
    } catch {
      resolvedFile = '';
    }
  }
  if (resolvedFile && !isInternal(resolvedFile) && !/[\\/]node_modules[\\/]/.test(resolvedFile)) {
    const resolved = path.resolve(resolvedFile);
    if (!ignore.some((dir) => resolved.startsWith(path.resolve(dir) + path.sep))) decision = displayPath(resolvedFile, cwd);
  }
  if (decisions.size >= MAX_DECISIONS) decisions.clear();
  decisions.set(key, decision);
  return decision;
}

/**
 * Captures the current application callsite. It reads V8's structured call
 * sites instead of formatting the stack as text and parsing it back, and
 * remembers per file whether it belongs to the application, because this runs
 * on every recorded call.
 */
export function captureCallsite(options: CallsiteOptions = {}): string | undefined {
  // The application's frame is almost always among the first few; look deeper only when it is not.
  for (const limit of [SHALLOW_FRAMES, DEEP_FRAMES]) {
    const frames = stackFrames(limit);
    if (typeof frames === 'string') return findAppFrame(frames, options);
    for (const frame of frames) {
      const file = frame.getFileName?.();
      if (!file) continue;
      const shown = decide(file, options);
      if (shown !== null) return sourceMapped(frame, options) ?? `${shown}:${frame.getLineNumber() ?? 0}`;
    }
    if (frames.length < limit) break;
  }
  return undefined;
}

/**
 * The frame's position in the original source, when a tool has installed an
 * `Error.prepareStackTrace` that applies source maps (Vitest and Jest do for
 * the files they transform, as does source-map-support). Only the one frame
 * already chosen is passed through it, so the cost is a single lookup per
 * call, and nothing changes when no such function is installed.
 */
function sourceMapped(frame: NodeJS.CallSite, options: CallsiteOptions): string | undefined {
  const prepare = Error.prepareStackTrace;
  if (typeof prepare !== 'function') return undefined;
  let text: unknown;
  try {
    text = prepare(new Error(), [frame]);
  } catch {
    return undefined;
  }
  if (typeof text !== 'string') return undefined;
  const parsed = parseStackLine(text.slice(text.lastIndexOf('\n') + 1));
  if (!parsed) return undefined;
  const shown = decide(parsed.file, options);
  return shown === null ? undefined : `${shown}:${parsed.line}`;
}

const SHALLOW_FRAMES = 12;
const DEEP_FRAMES = 40;

/**
 * The current stack as V8 call sites, below the recorder's own two frames
 * (this function and captureCallsite). Falls back to the formatted string if
 * another tool's prepareStackTrace still produced one.
 */
function stackFrames(limit: number): NodeJS.CallSite[] | string {
  const holder: { stack?: unknown } = {};
  const previousLimit = Error.stackTraceLimit;
  const previousPrepare = Error.prepareStackTrace;
  Error.stackTraceLimit = limit;
  Error.prepareStackTrace = (_error, frames) => frames;
  try {
    Error.captureStackTrace(holder, captureCallsite);
    const stack = holder.stack;
    return Array.isArray(stack) ? (stack as NodeJS.CallSite[]) : String(stack ?? '');
  } finally {
    Error.stackTraceLimit = previousLimit;
    Error.prepareStackTrace = previousPrepare;
  }
}
